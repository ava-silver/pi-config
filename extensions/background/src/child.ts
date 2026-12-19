/**
 * Child side of the terminal backend. A pi started by the parent with
 * `PI_SUBAGENT_CHANNEL` reports its activity to the channel's events file
 * and takes the parent's messages, answers, and interrupts from its inbox.
 * It gets ask_parent instead of the subagent tools and ask_user.
 *
 * Parent messages reach the model wrapped in <parent_agent> tags. A run is
 * reported to the parent (RunStarted/RunPaused/RunSettled) when a parent
 * message starts it, including across user interrupts (Escape) or retries
 * after a failed parent run. Turns the user starts while idle do not wake the
 * parent; their transcript still reaches it.
 */

import * as fs from "node:fs";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CHILD_EXCLUDED_TOOL_NAMES } from "../../shared/child-session.ts";
import { sessionCost } from "../../shared/session-cost.ts";
import { createParentQuestions } from "./ask-parent.ts";
import { assistantText, type Emit, finalOutput, messageRole, translateActivity } from "./backends/pi-events.ts";
import {
  appendLine,
  CHANNEL_ENV,
  channelPaths,
  type CompactionReply,
  isParentCommand,
  type ParentCommand,
  processIsRunning,
  tailJsonl,
  unwrapParentMessage,
  wrapParentMessage,
} from "./channel.ts";
import type { SubagentMeta } from "./domain.ts";

const CHANNEL_KEY: unique symbol = Symbol.for("pi.background-subagents.channel");
const PARENT_CHECK_MS = 2_000;
const CHILD_GUIDELINES = [
  "Messages wrapped in <parent_agent> tags come from the parent agent that delegated your task; your final reply is delivered to it when your turn ends (including if the user interrupts and resumes your run). Once a parent run finishes, later user messages in your terminal are just between you and the user.",
];

/**
 * The channel this process reports to, if it is a terminal subagent. The variable
 * is removed from the environment so programs the child runs (such as
 * another pi) do not report to the parent; the value survives /reload.
 */
export function subagentChannel(): string | undefined {
  const globals = globalThis as typeof globalThis & { [CHANNEL_KEY]?: string };
  const fromEnv = process.env[CHANNEL_ENV];
  if (fromEnv) {
    globals[CHANNEL_KEY] = fromEnv;
    delete process.env[CHANNEL_ENV];
  }
  return globals[CHANNEL_KEY];
}

function modelMeta(
  model: { readonly provider: string; readonly id: string; readonly contextWindow?: number } | undefined,
): Partial<SubagentMeta> {
  return {
    ...(model ? { modelLabel: `${model.provider}/${model.id}` } : {}),
    ...(model?.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
  };
}

function currentMeta(ctx: ExtensionContext): SubagentMeta {
  const sessionFilePath = ctx.sessionManager.getSessionFile();
  return {
    ...modelMeta(ctx.model),
    ...(sessionFilePath === undefined ? {} : { sessionFilePath }),
  };
}

type RunState = "idle" | "running" | "paused" | "failed";

export function setupSubagentChild(pi: ExtensionAPI, dir: string) {
  const paths = channelPaths(dir);
  const emit: Emit = (event) => appendLine(paths.events, event);
  const questions = createParentQuestions(emit, CHILD_GUIDELINES);
  pi.registerTool(questions.tool);

  let ctx: ExtensionContext | undefined;
  let stopInbox: (() => void) | undefined;
  let inboxStartTimer: ReturnType<typeof setTimeout> | undefined;
  let parentWatch: ReturnType<typeof setInterval> | undefined;
  /** Lifecycle of the current parent-delegated run. */
  let runState: RunState = "idle";
  /** True while honoring an explicit parent interrupt command. */
  let parentInterrupting = false;
  let lastAssistant: AssistantMessage | undefined;
  let lastText = "";

  const emitInterrupted = () => {
    const partialText = lastText || undefined;
    emit({
      _tag: "RunSettled",
      outcome: { _tag: "Interrupted", ...(partialText === undefined ? {} : { partialText }) },
    });
  };
  const emitUsage = (context: ExtensionContext) => {
    const usage = context.getContextUsage();
    const tokens = usage?.tokens ?? undefined;
    emit({
      _tag: "UsageChanged",
      ...(tokens === undefined ? {} : { tokens }),
      ...(usage?.contextWindow === undefined ? {} : { contextWindow: usage.contextWindow }),
      cost: sessionCost(context.sessionManager.getEntries()),
    });
  };
  const handle = (command: ParentCommand) => {
    if (!ctx) return;
    switch (command.type) {
      case "send":
        // pi decides after async input hooks whether a run is active, so a turn the
        // user starts meanwhile would reject a message sent without deliverAs.
        pi.sendUserMessage(wrapParentMessage(command.text), { deliverAs: "steer" });
        break;
      case "answer":
        questions.answer(command.questionId, command.text);
        break;
      case "interrupt":
        if (runState === "paused") {
          runState = "idle";
          parentInterrupting = false;
          emitInterrupted();
          if (!ctx.isIdle()) ctx.abort();
        } else {
          if (runState === "running") parentInterrupting = true;
          ctx.abort();
        }
        break;
      case "compact":
        compact(ctx, command.id, command.instructions);
        break;
    }
  };
  const compact = (context: ExtensionContext, id: string, instructions: string | undefined) => {
    const reply = (fields: Omit<CompactionReply, "type" | "id">) =>
      appendLine(paths.events, { type: "compacted", id, ...fields } satisfies CompactionReply);
    // Compaction aborts an active run, such as one the user started in this terminal.
    if (!context.isIdle()) return reply({ errorText: "The subagent is busy with a turn in its terminal." });
    context.compact({
      ...(instructions === undefined ? {} : { customInstructions: instructions }),
      onComplete: (result) => {
        emitUsage(context);
        reply({
          tokensBefore: result.tokensBefore,
          ...(result.estimatedTokensAfter === undefined ? {} : { estimatedTokensAfter: result.estimatedTokensAfter }),
        });
      },
      onError: (error) => reply({ errorText: error.message }),
    });
  };

  pi.on("session_start", (_event, context) => {
    ctx = context;
    const excluded = new Set<string>(CHILD_EXCLUDED_TOOL_NAMES);
    pi.setActiveTools(pi.getActiveTools().filter((name) => !excluded.has(name)));
    const messages = context.sessionManager
      .getBranch()
      .flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
    lastText = finalOutput(messages);
    emit({ _tag: "MetaChanged", meta: currentMeta(context) });
    emitUsage(context);
    // Start after startup finishes so the first prompt runs in a ready session.
    clearTimeout(inboxStartTimer);
    inboxStartTimer = setTimeout(() => {
      inboxStartTimer = undefined;
      if (!ctx) return;
      stopInbox ??= tailJsonl(paths.inbox, (value) => {
        if (isParentCommand(value)) handle(value);
      });
    }, 0);
    // The parent stops its children when it exits; this covers a parent that dies without cleanup.
    const parentPid = Number(fs.readFileSync(paths.parentPid, "utf8"));
    parentWatch ??= setInterval(() => {
      if (processIsRunning(parentPid)) return;
      clearInterval(parentWatch);
      parentInterrupting = true;
      context.abort();
      context.shutdown();
    }, PARENT_CHECK_MS);
  });
  pi.on("input", (event) => {
    if (runState === "running" || unwrapParentMessage(event.text) === undefined) return;
    runState = "running";
    parentInterrupting = false;
    lastAssistant = undefined;
    emit({ _tag: "RunStarted" });
  });
  pi.on("agent_start", () => {
    if (runState !== "paused" && runState !== "failed") return;
    runState = "running";
    parentInterrupting = false;
    lastAssistant = undefined;
    emit({ _tag: "RunStarted" });
  });
  pi.on("model_select", (event, context) => {
    const sessionFilePath = context.sessionManager.getSessionFile();
    emit({
      _tag: "MetaChanged",
      meta: {
        ...modelMeta(event.model),
        ...(sessionFilePath === undefined ? {} : { sessionFilePath }),
      },
    });
  });
  pi.on("message_update", (event) => translateActivity(event, emit));
  pi.on("tool_execution_start", (event) => translateActivity(event, emit));
  pi.on("tool_execution_update", (event) => translateActivity(event, emit));
  pi.on("tool_execution_end", (event) => translateActivity(event, emit));
  pi.on("message_end", (event, context) => {
    translateActivity(event, emit);
    if (messageRole(event.message) !== "assistant") return;
    lastAssistant = event.message as AssistantMessage;
    lastText = assistantText(lastAssistant) || lastText;
    emitUsage(context);
    emit({ _tag: "MetaChanged", meta: currentMeta(context) });
  });
  pi.on("agent_settled", (event) => {
    if (runState !== "running") return;
    const interruptedByParent = parentInterrupting;
    parentInterrupting = false;
    const partialText = lastText || undefined;
    const partial = partialText === undefined ? {} : { partialText };
    if (event.aborted) {
      if (interruptedByParent) {
        runState = "idle";
        emitInterrupted();
      } else {
        // User interrupted in the child terminal (e.g., to ask a question or switch models).
        // Pause rather than failing so the parent waits and the resumed turn still reports back.
        runState = "paused";
        emit({ _tag: "RunPaused" });
      }
    } else if (lastAssistant?.stopReason === "error") {
      runState = "failed";
      emit({
        _tag: "RunSettled",
        outcome: { _tag: "Failed", errorText: lastAssistant.errorMessage ?? "Run failed", ...partial },
      });
    } else {
      runState = "idle";
      emit({ _tag: "RunSettled", outcome: { _tag: "Completed", finalText: lastText } });
    }
  });
  pi.on("session_shutdown", (event) => {
    clearTimeout(inboxStartTimer);
    inboxStartTimer = undefined;
    stopInbox?.();
    stopInbox = undefined;
    clearInterval(parentWatch);
    parentWatch = undefined;
    questions.close();
    if ((runState === "running" || runState === "paused") && event.reason === "quit")
      emit({ _tag: "RunSettled", outcome: { _tag: "Failed", errorText: "The subagent's pi exited." } });
    ctx = undefined;
  });
}
