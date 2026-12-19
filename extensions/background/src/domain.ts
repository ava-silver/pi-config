/**
 * Domain model for subagents.
 *
 * Everything downstream of the pi backend (manager, tools, UI) speaks only
 * these types.
 */

import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

/** Shared reasoning-effort scale (pi's thinking levels). Omitted = inherit the parent level. */
export const REASONING_EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export type SubagentStatus = "running" | "paused" | "done" | "error";

/** Parent-session context resolved by the tool layer and passed opaquely. */
export interface ParentContext {
  readonly parentCwd: string;
  readonly projectTrusted: boolean;
  /** Parent pi model, for the pi backend's "inherit" default. */
  readonly inheritedModel?: { readonly provider: string; readonly id: string };
  readonly inheritedThinkingLevel?: string;
  /** Parent model registry; required by the pi backend to resolve models. */
  readonly modelRegistry?: ModelRegistry;
}

export interface SpawnTask {
  readonly prompt: string;
  readonly title: string;
  readonly cwd: string;
  /** "provider/model-id" or bare model id. Omitted = inherit the parent model. */
  readonly model?: string;
  readonly reasoningEffort?: ReasoningEffort;
  readonly parent: ParentContext;
}

export interface SubagentMeta {
  readonly modelLabel?: string;
  readonly contextWindow?: number;
  readonly sessionFilePath?: string;
  readonly nativeSessionId?: string;
}

export interface PersistedSubagent {
  readonly version: 1;
  readonly ownerPid?: number;
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly cwd: string;
  readonly status: SubagentStatus;
  readonly createdAt: number;
  readonly settledAt?: number;
  readonly errorText?: string;
  readonly finalText: string;
  /** Context occupancy when the subagent last settled, shown until its session reports a new value. */
  readonly contextTokens?: number;
  readonly meta: SubagentMeta;
}

// --- Transcript ------------------------------------------------------------

export type TranscriptPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "thinking";
      readonly text: string;
      readonly redacted?: boolean;
    }
  | {
      readonly type: "toolCall";
      readonly toolId: string;
      readonly name: string;
      readonly argsPreview?: string;
    };

export type TranscriptItem =
  | { readonly kind: "user"; readonly text: string }
  | {
      readonly kind: "assistant";
      readonly parts: ReadonlyArray<TranscriptPart>;
    }
  | {
      readonly kind: "toolResult";
      readonly toolId: string;
      readonly name: string;
      readonly isError: boolean;
      readonly outputPreview?: string;
    };

export interface LiveToolState {
  readonly toolId: string;
  readonly name: string;
  readonly argsPreview?: string;
  readonly outputPreview?: string;
  readonly done?: boolean;
  readonly isError?: boolean;
}

export interface QueuedMessage {
  readonly text: string;
  readonly kind: "steer" | "follow-up";
}

export interface SubagentQuestion {
  readonly id: string;
  readonly text: string;
}

// --- Events ------------------------------------------------------------------

export type RunOutcome =
  | { readonly _tag: "Completed"; readonly finalText: string }
  | {
      readonly _tag: "Failed";
      readonly errorText: string;
      readonly partialText?: string;
    }
  | { readonly _tag: "Interrupted"; readonly partialText?: string };

/**
 * Normalized activity stream. Previews (`argsPreview`, `outputPreview`) are
 * pre-flattened single-line strings because the UI only ever renders one
 * sanitized line, which keeps three different native tool-result shapes out
 * of the interface.
 */
export type SubagentEvent =
  // lifecycle (a session can run multiple turns via send())
  | { readonly _tag: "RunStarted" }
  | { readonly _tag: "RunPaused" }
  | { readonly _tag: "RunSettled"; readonly outcome: RunOutcome }
  // transcript building blocks
  | { readonly _tag: "UserMessage"; readonly text: string }
  | {
      readonly _tag: "AssistantDelta";
      readonly kind: "text" | "thinking";
      readonly delta: string;
    }
  | {
      readonly _tag: "AssistantMessage";
      readonly parts: ReadonlyArray<TranscriptPart>;
    }
  | {
      readonly _tag: "ToolStart";
      readonly toolId: string;
      readonly name: string;
      readonly argsPreview?: string;
    }
  | {
      readonly _tag: "ToolUpdate";
      readonly toolId: string;
      readonly outputPreview?: string;
    }
  | {
      readonly _tag: "ToolEnd";
      readonly toolId: string;
      readonly name: string;
      readonly isError: boolean;
      readonly outputPreview?: string;
    }
  // bookkeeping
  | {
      readonly _tag: "QueueChanged";
      readonly queued: ReadonlyArray<QueuedMessage>;
    }
  | { readonly _tag: "QuestionAsked"; readonly question: SubagentQuestion }
  | { readonly _tag: "QuestionClosed"; readonly questionId: string }
  | { readonly _tag: "OutputRestored"; readonly finalText: string }
  | {
      readonly _tag: "UsageChanged";
      readonly tokens?: number;
      readonly contextWindow?: number;
      /** Cumulative billed cost of the subagent session. */
      readonly cost?: number;
    }
  | { readonly _tag: "MetaChanged"; readonly meta: Partial<SubagentMeta> };

// --- Session ----------------------------------------------------------------

export interface CompactionOutcome {
  readonly tokensBefore: number;
  readonly estimatedTokensAfter?: number;
}

/** Receives a session's events, starting with those it emits while it starts. */
export type EventSink = (event: SubagentEvent) => void;

/** What the manager consumes from a running subagent session. Failed operations reject with an `Error`. */
export interface SubagentSession {
  meta(): SubagentMeta;
  send(text: string): Promise<void>;
  answer(questionId: string, text: string): Promise<void>;
  /** Summarize an idle session's conversation; the manager never calls it during a run. */
  compact(instructions?: string): Promise<CompactionOutcome>;
  /** Stop the current run. Never rejects. */
  interrupt(): Promise<void>;
  /** Show the subagent's own terminal to the user, starting it again if its pi exited. Absent for headless sessions. */
  open?(): Promise<void>;
  /** End the session and release its process or terminal. Idempotent; later calls return the first call's promise. */
  close(): Promise<void>;
}

export type SpawnFn = (task: SpawnTask, onEvent: EventSink) => Promise<SubagentSession>;
export type ResumeFn = (task: SpawnTask, sessionFilePath: string, onEvent: EventSink) => Promise<SubagentSession>;

// --- Snapshot ---------------------------------------------------------------

/**
 * The manager folds `SubagentEvent`s into one snapshot per subagent. This is
 * everything the tools, footer status, and both TUI views read.
 */
export interface SubagentSnapshot {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly cwd: string;
  readonly status: SubagentStatus;
  readonly createdAt: number;
  /** Timestamp of the most recent child event, for progress checks. */
  readonly lastActivityAt: number;
  readonly settledAt?: number;
  readonly errorText?: string;
  readonly meta: SubagentMeta;
  readonly usage: { readonly tokens?: number; readonly contextWindow?: number };
  /** Cumulative billed cost, including cache warming and compaction. */
  readonly cost: number;
  readonly transcript: ReadonlyArray<TranscriptItem>;
  /** Streaming assistant buffers, cleared when the finalized message lands. */
  readonly liveAssistant?: { readonly text: string; readonly thinking: string };
  readonly liveTools: ReadonlyArray<LiveToolState>;
  readonly queued: ReadonlyArray<QueuedMessage>;
  readonly pendingQuestions: ReadonlyArray<SubagentQuestion>;
  readonly compacting: boolean;
  /** Final text of the most recent completed run (v1 `finalOutput`). */
  readonly finalText: string;
  /** Count of finalized assistant messages. */
  readonly turns: number;
  /** Number of times the user interrupted an active run in the child terminal. */
  readonly userInterrupts: number;
}

export function formatElapsed(snap: SubagentSnapshot) {
  const end = snap.settledAt ?? Date.now();
  const totalSeconds = Math.max(0, Math.round((end - snap.createdAt) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m${seconds.toString().padStart(2, "0")}s` : `${seconds}s`;
}

/** Memoize an async teardown so every caller shares the first call's promise. */
export function once(run: () => Promise<void>): () => Promise<void> {
  let result: Promise<void> | undefined;
  return () => (result ??= run());
}
