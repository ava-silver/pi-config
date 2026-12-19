/**
 * pi backend -- real implementation over the pi SDK.
 *
 * Each subagent is an in-process `AgentSession` (a port of v1
 * subagents/manager.ts + shared/child-session.ts):
 * - real session files visible in /resume, child resources loaded per-cwd
 *   with trust gating, and the child tool denylist;
 * - `session.subscribe()` events translated to normalized SubagentEvents;
 * - send() steers a streaming run or starts a fresh prompt() when idle;
 * - interrupt clears the queue and aborts; close() emits the child
 *   session_shutdown hook and disposes the session.
 */

import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { AgentSession, AgentSessionEvent, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { createParentQuestions } from "../ask-parent.ts";
import type { EventSink, SpawnTask, SubagentMeta, SubagentSession } from "../domain.ts";
import { once } from "../domain.ts";
import { boundedError, type Emit, finalOutput, messageRole, replayTranscript, translateActivity } from "./pi-events.ts";
import {
  bindChildSessionExtensions,
  childToolPolicy,
  createChildResources,
  resolveChildModel,
  shutdownAndDisposeChildSession,
  waitForChildSessionOperation,
} from "../../../shared/child-session.ts";
import { sessionCost } from "../../../shared/session-cost.ts";
import { createToolCallTimeoutGuard } from "../../../shared/tool-call-timeout.ts";

type ThinkingLevel = NonNullable<NonNullable<Parameters<typeof createAgentSession>[0]>["thinkingLevel"]>;

// --- The session ------------------------------------------------------------------

interface PiSessionState {
  closed: boolean;
  runError: string | undefined;
  settled: boolean;
}

type ParentQuestions = ReturnType<typeof createParentQuestions>;

function lastAssistantMessage(session: AgentSession): AssistantMessage | undefined {
  return session.messages.findLast((msg) => messageRole(msg) === "assistant") as AssistantMessage | undefined;
}

interface ChildSessionSetup {
  task: SpawnTask;
  model: Model<Api>;
  thinkingLevel: ThinkingLevel | undefined;
  askParentTool: ParentQuestions["tool"];
  sessionFilePath?: string;
}

async function createChildSession(setup: ChildSessionSetup) {
  try {
    const { loader, settingsManager } = await createChildResources({
      cwd: setup.task.cwd,
      projectTrusted: setup.task.parent.projectTrusted,
    });
    const { session } = await createAgentSession({
      cwd: setup.task.cwd,
      sessionManager: setup.sessionFilePath
        ? SessionManager.open(setup.sessionFilePath, undefined, setup.task.cwd)
        : SessionManager.create(setup.task.cwd),
      settingsManager,
      resourceLoader: loader,
      model: setup.model,
      ...(setup.thinkingLevel === undefined ? {} : { thinkingLevel: setup.thinkingLevel }),
      customTools: [setup.askParentTool],
      ...childToolPolicy(),
    });
    try {
      await bindChildSessionExtensions(session);
    } catch (error) {
      await shutdownAndDisposeChildSession(session);
      throw error;
    }
    return session;
  } catch (error) {
    throw new Error(boundedError(error), { cause: error });
  }
}

interface SessionControl {
  currentMeta(): SubagentMeta;
  emitUsage(): void;
  handleEvent(event: AgentSessionEvent): void;
  startRun(text: string): void;
}

interface SessionControlSetup {
  session: AgentSession;
  registry: NonNullable<SpawnTask["parent"]["modelRegistry"]>;
  state: PiSessionState;
  emit: Emit;
  toolTimeout: ReturnType<typeof createToolCallTimeoutGuard>;
}

function createSessionControl(setup: SessionControlSetup): SessionControl {
  const { session, registry, state, emit, toolTimeout } = setup;
  const activeModel = (): Model<Api> | undefined => {
    const sessionModel = session.model;
    const last = lastAssistantMessage(session);
    if (!last || (sessionModel && (last.provider !== sessionModel.provider || last.model !== sessionModel.id)))
      return sessionModel;
    return registry.find(last.provider, last.responseModel ?? last.model) ?? sessionModel;
  };
  const currentMeta = (): SubagentMeta => {
    const model = activeModel();
    return {
      ...(model ? { modelLabel: `${model.provider}/${model.id}` } : {}),
      ...(model?.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(session.sessionFile === undefined ? {} : { sessionFilePath: session.sessionFile }),
    };
  };
  const emitUsage = () => {
    const usage = session.getContextUsage();
    const tokens = usage?.tokens;
    const contextWindow = activeModel()?.contextWindow ?? usage?.contextWindow;
    emit({
      _tag: "UsageChanged",
      ...(tokens == null ? {} : { tokens }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      cost: sessionCost(session.sessionManager.getEntries()),
    });
  };
  const settle = () => {
    if (state.settled) return;
    state.settled = true;
    const last = lastAssistantMessage(session);
    const partialText = finalOutput(session.messages) || undefined;
    if (last?.stopReason === "aborted") {
      emit({
        _tag: "RunSettled",
        outcome: {
          _tag: "Interrupted",
          ...(partialText === undefined ? {} : { partialText }),
        },
      });
      return;
    }
    const errorText =
      state.runError ?? (last?.stopReason === "error" ? (last.errorMessage ?? "Run failed") : undefined);
    if (errorText !== undefined) {
      emit({
        _tag: "RunSettled",
        outcome: {
          _tag: "Failed",
          errorText: boundedError(errorText),
          ...(partialText === undefined ? {} : { partialText }),
        },
      });
      return;
    }
    emit({
      _tag: "RunSettled",
      outcome: { _tag: "Completed", finalText: finalOutput(session.messages) },
    });
  };
  const handleEvent = (event: AgentSessionEvent) => {
    if (state.closed) return;
    switch (event.type) {
      case "agent_start":
        toolTimeout.apply(session);
        state.settled = false;
        emit({ _tag: "RunStarted" });
        break;
      case "message_update":
      case "tool_execution_start":
      case "tool_execution_update":
      case "tool_execution_end":
        translateActivity(event, emit);
        break;
      case "message_end":
        translateActivity(event, emit);
        if (messageRole(event.message) === "assistant") {
          emitUsage();
          emit({ _tag: "MetaChanged", meta: currentMeta() });
        }
        break;
      case "queue_update":
        emit({
          _tag: "QueueChanged",
          queued: [
            ...event.steering.map((text) => ({ text, kind: "steer" as const })),
            ...event.followUp.map((text) => ({
              text,
              kind: "follow-up" as const,
            })),
          ],
        });
        break;
      case "entry_appended":
        emitUsage();
        break;
      case "agent_settled":
        settle();
        break;
    }
  };
  const startRun = (text: string) => {
    state.runError = undefined;
    state.settled = false;
    emit({ _tag: "RunStarted" });
    void session.prompt(text).catch((error) => {
      state.runError = boundedError(error);
      if (!session.isStreaming) settle();
    });
  };
  return { currentMeta, emitUsage, handleEvent, startRun };
}

interface CloseSetup {
  session: AgentSession;
  state: PiSessionState;
  questions: ParentQuestions;
  unsubscribe: () => void;
}

async function closePiSession(setup: CloseSetup) {
  setup.state.closed = true;
  setup.questions.close();
  setup.unsubscribe();
  try {
    setup.session.clearQueue();
  } catch {
    // The queue may already be torn down; closing proceeds regardless.
  }
  await waitForChildSessionOperation(setup.session.abort(), 5_000);
  await shutdownAndDisposeChildSession(setup.session);
}

async function interruptPiSession(session: AgentSession, state: PiSessionState, emit: Emit) {
  if (state.closed) return;
  try {
    session.clearQueue();
  } catch {
    // The queue may already be torn down; abort below still runs.
  }
  await session.abort().catch(() => undefined);
  while (!state.closed && session.isStreaming) await new Promise((resolve) => setTimeout(resolve, 50));
  if (!state.closed && !state.settled) {
    state.settled = true;
    emit({ _tag: "RunSettled", outcome: { _tag: "Interrupted" } });
  }
}

async function compactPiSession(session: AgentSession, control: SessionControl, instructions: string | undefined) {
  try {
    const result = await session.compact(instructions);
    control.emitUsage();
    return {
      tokensBefore: result.tokensBefore,
      ...(result.estimatedTokensAfter === undefined ? {} : { estimatedTokensAfter: result.estimatedTokensAfter }),
    };
  } catch (error) {
    throw new Error(boundedError(error), { cause: error });
  }
}

const requireModel = (model: Model<Api> | undefined) => {
  if (!model) throw new Error("No model to run the subagent on.");
  return model;
};

/**
 * The model a saved session last ran on, from the parent's registry. A child session's own registry lacks
 * extension-provided providers when it restores the model, so Pi would silently pick another provider's default.
 */
export function recordedModel(registry: ModelRegistry, sessionFilePath: string, cwd: string) {
  const recorded = SessionManager.open(sessionFilePath, undefined, cwd).buildSessionContext().model;
  if (!recorded) throw new Error("The saved subagent session records no model.");
  const model = registry.find(recorded.provider, recorded.modelId);
  if (!model)
    throw new Error(`Unknown model "${recorded.provider}/${recorded.modelId}" in the saved subagent session.`);
  return model;
}

async function makePiSession(task: SpawnTask, onEvent: EventSink, sessionFilePath?: string): Promise<SubagentSession> {
  const registry = task.parent.modelRegistry;
  if (!registry) throw new Error("pi backend requires the parent session's model registry.");
  let model: Model<Api>;
  try {
    model = sessionFilePath
      ? recordedModel(registry, sessionFilePath, task.cwd)
      : requireModel(resolveChildModel(registry, task.model, task.parent.inheritedModel));
  } catch (error) {
    throw new Error(boundedError(error), { cause: error });
  }
  const thinkingLevel = sessionFilePath
    ? undefined
    : ((task.reasoningEffort ?? task.parent.inheritedThinkingLevel) as ThinkingLevel | undefined);
  const state: PiSessionState = { closed: false, runError: undefined, settled: false };
  const emit: Emit = (event) => {
    if (!state.closed) onEvent(event);
  };
  const questions = createParentQuestions(emit);
  const session = await createChildSession({
    task,
    model,
    thinkingLevel,
    askParentTool: questions.tool,
    ...(sessionFilePath === undefined ? {} : { sessionFilePath }),
  });
  const toolTimeout = createToolCallTimeoutGuard();
  toolTimeout.apply(session);
  const control = createSessionControl({ session, registry, state, emit, toolTimeout });
  const unsubscribe = session.subscribe((event) => control.handleEvent(event));
  try {
    session.sessionManager.appendSessionInfo(`subagent: ${task.title}`);
  } catch {
    // The session name is cosmetic; the run proceeds without it.
  }
  emit({ _tag: "MetaChanged", meta: control.currentMeta() });
  if (sessionFilePath) {
    replayTranscript(session.messages, emit);
    control.emitUsage();
  } else control.startRun(task.prompt);
  return {
    meta: () => control.currentMeta(),
    async send(text) {
      if (state.closed) throw new Error("Subagent session is closed.");
      if (!session.isStreaming) return control.startRun(text);
      try {
        await session.steer(text);
      } catch (error) {
        throw new Error(boundedError(error), { cause: error });
      }
    },
    answer: (questionId, text) =>
      questions.answer(questionId, text)
        ? Promise.resolve()
        : Promise.reject(new Error(`Question "${questionId}" is no longer pending.`)),
    async compact(instructions) {
      if (state.closed) throw new Error("Subagent session is closed.");
      return compactPiSession(session, control, instructions);
    },
    interrupt: () => interruptPiSession(session, state, emit),
    close: once(() => closePiSession({ session, state, questions, unsubscribe })),
  };
}

export const spawnPiSession = (task: SpawnTask, onEvent: EventSink) => makePiSession(task, onEvent);

export const resumePiSession = (task: SpawnTask, sessionFilePath: string, onEvent: EventSink) =>
  makePiSession(task, onEvent, sessionFilePath);
