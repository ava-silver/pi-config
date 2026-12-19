/**
 * Scripted stub session for testing:
 *
 * - streams a plausible turn (thinking deltas, one fake tool cycle, text
 *   deltas, usage ramp, a final assistant message, RunSettled);
 * - supports send() while running (queued-steer rendering) and while idle
 *   (fresh run);
 * - supports interrupt (RunSettled Interrupted -> status "error");
 * - compaction always succeeds with fixed token counts;
 * - fails the run when the prompt starts with "FAIL:" (error-path testing);
 * - appends every event to a JSONL "session file" in tmpdir.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { EventSink, QueuedMessage, SpawnTask, SubagentMeta, SubagentSession } from "../domain.ts";
import { once } from "../domain.ts";

export interface StubProfile {
  readonly defaultModelLabel: string;
  readonly contextWindow: number;
  readonly toolName: string;
  readonly cadenceMs: number;
}

const STUB_DIR = path.join(os.tmpdir(), "subagents-stub");
let sessionCounter = 0;

export function makeStubSpawn(profile: StubProfile): (task: SpawnTask, onEvent: EventSink) => Promise<SubagentSession> {
  return (task, onEvent) => Promise.resolve(makeStubSession(profile, task, onEvent));
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((line) => line.trim())
      ?.trim() ?? ""
  );
}

function chunked(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

interface StubTurn {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

function makeStubSession(profile: StubProfile, task: SpawnTask, onEvent: EventSink): SubagentSession {
  const sessionId = `stub-pi-${++sessionCounter}`;
  const sessionFile = path.join(STUB_DIR, `${sessionId}.jsonl`);

  const state = {
    meta: {
      modelLabel: task.model ?? profile.defaultModelLabel,
      contextWindow: profile.contextWindow,
      sessionFilePath: sessionFile,
      nativeSessionId: sessionId,
    } satisfies SubagentMeta,
    /** Prompts waiting for the current turn to finish, in submission order. */
    pending: [] as string[],
    turnCount: 0,
    closed: false,
    active: undefined as StubTurn | undefined,
    question: undefined as { id: string; answer: (text: string) => void } | undefined,
  };

  const emit: EventSink = (event) => {
    if (state.closed) return;
    try {
      fs.appendFileSync(sessionFile, `${JSON.stringify(event)}\n`);
    } catch {
      // The fake session file is best-effort.
    }
    if (event._tag === "MetaChanged") state.meta = { ...state.meta, ...event.meta };
    onEvent(event);
  };

  const queuedView = (): ReadonlyArray<QueuedMessage> =>
    state.pending.map((text) => ({ text, kind: "steer" as const }));

  const askParent = (questionId: string, question: string, signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
      signal.addEventListener("abort", onAbort, { once: true });
      state.question = {
        id: questionId,
        answer: (text) => {
          signal.removeEventListener("abort", onAbort);
          resolve(text);
        },
      };
      emit({ _tag: "QuestionAsked", question: { id: questionId, text: question } });
    }).finally(() => {
      state.question = undefined;
    });

  const runTurn = async (userText: string, turn: number, signal: AbortSignal) => {
    const pause = () => delay(profile.cadenceMs, undefined, { signal });
    emit({ _tag: "RunStarted" });
    let effectiveText = userText;
    if (userText.trimStart().startsWith("ASK:")) {
      // Asking takes a model turn, so the question arrives after spawn returns.
      await pause();
      const questionId = `q-${turn + 1}`;
      const answer = await askParent(questionId, userText.replace(/^\s*ASK:\s*/, ""), signal);
      emit({ _tag: "QuestionClosed", questionId });
      effectiveText = `${userText}\nParent response: ${answer}`;
    }
    const failing = effectiveText.trimStart().startsWith("FAIL:");

    const thinking = "Looking at the task and planning an approach...";
    for (const delta of chunked(thinking, 16)) {
      emit({ _tag: "AssistantDelta", kind: "thinking", delta });
      await pause();
    }

    const toolId = `${sessionId}-tool-${turn}`;
    const argsPreview = `{"command":"ls ${task.cwd}"}`;
    emit({
      _tag: "AssistantMessage",
      parts: [
        { type: "thinking", text: thinking },
        { type: "text", text: `I'll run ${profile.toolName} to look around first.` },
        { type: "toolCall", toolId, name: profile.toolName, argsPreview },
      ],
    });
    emit({ _tag: "ToolStart", toolId, name: profile.toolName, argsPreview });
    await pause();
    emit({ _tag: "ToolUpdate", toolId, outputPreview: "src docs package.json" });
    await pause();
    emit({ _tag: "ToolEnd", toolId, name: profile.toolName, isError: false, outputPreview: "src docs package.json" });
    emit({
      _tag: "UsageChanged",
      tokens: Math.min(profile.contextWindow, 2400 * (turn + 1)),
      contextWindow: profile.contextWindow,
    });

    if (failing) {
      await pause();
      emit({
        _tag: "RunSettled",
        outcome: { _tag: "Failed", errorText: `[stub] task failed as requested by FAIL: prefix` },
      });
      return;
    }

    const finalText =
      `[stub] completed: ${firstLine(effectiveText).slice(0, 200)}\n\n` +
      `This is a stub subagent turn ${turn + 1}.` +
      (effectiveText.includes("Parent response:") ? `\n${effectiveText.split("Parent response:")[1]?.trim()}` : "");
    for (const delta of chunked(finalText, 24)) {
      emit({ _tag: "AssistantDelta", kind: "text", delta });
      await pause();
    }
    emit({ _tag: "AssistantMessage", parts: [{ type: "text", text: finalText }] });
    emit({
      _tag: "UsageChanged",
      tokens: Math.min(profile.contextWindow, 2400 * (turn + 1) + 900),
      contextWindow: profile.contextWindow,
    });
    emit({ _tag: "RunSettled", outcome: { _tag: "Completed", finalText } });
  };

  // One turn at a time, in submission order. Each turn has its own controller
  // so interrupt() stops it and the next prompt still starts a fresh turn.
  const startNext = () => {
    const text = state.pending.shift();
    if (text === undefined || state.closed) return;
    emit({ _tag: "QueueChanged", queued: queuedView() });
    emit({ _tag: "UserMessage", text });
    const controller = new AbortController();
    const done = runTurn(text, state.turnCount++, controller.signal)
      .catch(() => emit({ _tag: "RunSettled", outcome: { _tag: "Interrupted" } }))
      .finally(() => {
        state.active = undefined;
        startNext();
      });
    state.active = { controller, done };
  };

  const submit = (text: string) => {
    if (state.closed) return Promise.reject(new Error("Subagent session is closed."));
    state.pending.push(text);
    // Show the queued steer line until the current turn finishes.
    if (state.active) emit({ _tag: "QueueChanged", queued: queuedView() });
    else startNext();
    return Promise.resolve();
  };

  // Announce metadata, then kick off the initial run.
  try {
    fs.mkdirSync(STUB_DIR, { recursive: true });
  } catch {
    // The fake session file directory is best-effort.
  }
  emit({ _tag: "MetaChanged", meta: state.meta });
  void submit(task.prompt);

  return {
    meta: () => state.meta,
    send: submit,
    answer(questionId, text) {
      if (state.question?.id !== questionId)
        return Promise.reject(new Error(`Stub question "${questionId}" is no longer pending.`));
      state.question.answer(text);
      return Promise.resolve();
    },
    compact: () => Promise.resolve({ tokensBefore: 50_000, estimatedTokensAfter: 5_000 }),
    async interrupt() {
      // Drop queued prompts so interrupting cannot immediately start another
      // turn, then stop the active turn.
      state.pending = [];
      emit({ _tag: "QueueChanged", queued: [] });
      const turn = state.active;
      turn?.controller.abort();
      await turn?.done;
    },
    close: once(async () => {
      state.closed = true;
      state.pending = [];
      state.active?.controller.abort();
      await state.active?.done;
    }),
  };
}
