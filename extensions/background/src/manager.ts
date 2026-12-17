/**
 * SubagentManager -- owns the registry of running/finished subagents.
 *
 * Each subagent is a scoped SubagentSession (spawned by spawnPiSession) plus
 * a pump fiber that folds its normalized event stream into a mutable
 * `SubagentSnapshot`. Closing a subagent's scope kills the underlying
 * session/process and stops the pump.
 *
 * The manager also exposes a synchronous `SubagentReadModel` so the
 * imperative TUI components (which render synchronously) can read snapshots
 * and issue fire-and-forget commands without touching the Effect runtime.
 */

import { Context, Effect, Exit, Fiber, Layer, Result, Scope, Stream } from "effect";
import type {
  LiveToolState,
  ParentContext,
  PersistedSubagent,
  RunOutcome,
  SpawnTask,
  SubagentEvent,
  SubagentMeta,
  SubagentQuestion,
  SubagentSession,
  SubagentSnapshot,
  SubagentStatus,
  TranscriptItem,
} from "./domain.ts";
import { execRex, rexHost } from "./backends/rex.ts";
import { resumePiSession, spawnPiSession } from "./backends/pi.ts";
import { makeTerminalBackend } from "./backends/terminal.ts";
import { ConcurrencyLimitError, SendError, SpawnError } from "./domain.ts";

export const MAX_RUNNING = 16;
export const MAX_TRACKED = 64;
const STOP_TIMEOUT_MS = 5_000;
const ERROR_TEXT_MAX_LENGTH = 4_096;

function bounded(text: string) {
  return text.slice(0, ERROR_TEXT_MAX_LENGTH);
}

// --- Internal state -----------------------------------------------------------

/** Mutable snapshot; exposed to readers via the readonly SubagentSnapshot type. */
interface MutableSnapshot {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  status: SubagentStatus;
  createdAt: number;
  lastActivityAt: number;
  settledAt?: number;
  errorText?: string;
  meta: SubagentMeta;
  usage: { tokens?: number; contextWindow?: number };
  cost: number;
  transcript: TranscriptItem[];
  liveAssistant?: { text: string; thinking: string };
  liveTools: LiveToolState[];
  queued: SubagentSnapshot["queued"];
  pendingQuestions: SubagentQuestion[];
  compacting: boolean;
  finalText: string;
  turns: number;
  userInterrupts: number;
}

interface Entry {
  snapshot: MutableSnapshot;
  session: SubagentSession;
  scope: Scope.Closeable;
  pump?: Fiber.Fiber<void>;
  liveToolMap: Map<string, LiveToolState>;
  /** Idle restart dispatched but RunStarted not folded yet; counts as running
   * so concurrent restarts cannot race past the cap. */
  restarting?: boolean;
}

// --- Read model ----------------------------------------------------------------

/** Synchronous bridge for the TUI. Snapshots are live objects; do not mutate. */
export interface SubagentReadModel {
  list(): ReadonlyArray<SubagentSnapshot>;
  get(id: string): SubagentSnapshot | undefined;
  size(): number;
  /** Any-change notification (footer status, dashboard). */
  subscribe(listener: () => void): () => void;
  /** Per-subagent notification (takeover view). */
  subscribeTo(id: string, listener: () => void): () => void;
  /** Fire-and-forget: answer a pending question or steer/continue a subagent. */
  requestMessage(id: string, text: string): void;
  /** Fire-and-forget: abort a running subagent (dashboard `x`, takeover). */
  requestAbort(id: string): void;
  /**
   * Register the settle hook. `consumed` is true when an active
   * a wait or cancel is collecting the result (so it must not also be
   * delivered as a follow-up message).
   */
  setOnSettled(hook: ((snap: SubagentSnapshot, consumed: boolean) => void) | undefined): void;
  setOnQuestion(
    hook: ((snap: SubagentSnapshot, question: SubagentQuestion, consumed: boolean) => void) | undefined,
  ): void;
}

// --- Service --------------------------------------------------------------------

export interface CancelResult {
  readonly id: string;
  readonly title: string;
  readonly status: SubagentStatus;
  readonly cancelled: boolean;
}

export interface CompactResult {
  readonly id: string;
  readonly title: string;
  readonly tokensBefore?: number;
  readonly estimatedTokensAfter?: number;
  readonly errorText?: string;
}

export interface RemoveResult {
  readonly id: string;
  readonly title: string;
  readonly errorText?: string;
}

export type SubagentMessageResult =
  | { readonly kind: "answered"; readonly question: SubagentQuestion }
  | { readonly kind: "sent" };

export interface SubagentManagerShape {
  spawn(task: SpawnTask): Effect.Effect<SubagentSnapshot, SpawnError | ConcurrencyLimitError>;
  restore(records: ReadonlyArray<PersistedSubagent>, parent: ParentContext): Effect.Effect<void>;
  /** Number new subagents above `highest`, so ids from an earlier process are not reused. */
  reserveIds(highest: number): Effect.Effect<void>;
  /**
   * Wait until all listed subagents are settled. Unknown ids are treated as
   * settled (the tool layer validates ids first). While waiting, settles for
   * these ids are marked "consumed". Interruption (tool abort) releases the
   * interest and leaves the subagents running.
   */
  waitFor(ids: ReadonlyArray<string>, onPending?: (pending: string[]) => void): Effect.Effect<void>;
  /** Cancel running subagents; resolves when they have settled. */
  cancel(ids: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<CancelResult>>;
  /** Compact idle subagents concurrently; running ones are refused. */
  compact(ids: ReadonlyArray<string>, instructions?: string): Effect.Effect<ReadonlyArray<CompactResult>>;
  /** Stop tracking idle subagents and close their sessions; busy ones are refused. */
  remove(ids: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<RemoveResult>>;
  message(id: string, text: string): Effect.Effect<SubagentMessageResult, SendError>;
  send(id: string, text: string): Effect.Effect<void, SendError>;
  answer(id: string, text: string): Effect.Effect<SubagentQuestion, SendError>;
  /** Show a subagent's terminal to the user. False for headless subagents, which have none. */
  open(id: string): Effect.Effect<boolean, SendError>;
  get(id: string): Effect.Effect<SubagentSnapshot | undefined>;
  readonly list: Effect.Effect<ReadonlyArray<SubagentSnapshot>>;
  readonly disposeAll: Effect.Effect<void>;
  readonly view: SubagentReadModel;
}

export class SubagentManager extends Context.Service<SubagentManager, SubagentManagerShape>()(
  "subagents/SubagentManager",
) {}

// --- Implementation --------------------------------------------------------------

type SpawnFn = (task: SpawnTask) => Effect.Effect<SubagentSession, SpawnError, Scope.Scope>;
type ResumeFn = (task: SpawnTask, sessionFilePath: string) => Effect.Effect<SubagentSession, SpawnError, Scope.Scope>;
type RunDetached = <A, E>(effect: Effect.Effect<A, E, never>) => Fiber.Fiber<A, E>;

interface ManagerState {
  entries: Map<string, Entry>;
  waitInterest: Map<string, number>;
  listeners: Set<() => void>;
  changeWaiters: Array<() => void>;
  idListeners: Map<string, Set<() => void>>;
  cleanups: Set<Fiber.Fiber<unknown>>;
  runDetached: RunDetached;
  counter: number;
  reserved: number;
  disposed: boolean;
  onSettled: ((snap: SubagentSnapshot, consumed: boolean) => void) | undefined;
  onQuestion: ((snap: SubagentSnapshot, question: SubagentQuestion, consumed: boolean) => void) | undefined;
}

function createManagerState(runDetached: RunDetached): ManagerState {
  return {
    entries: new Map(),
    waitInterest: new Map(),
    listeners: new Set(),
    changeWaiters: [],
    idListeners: new Map(),
    cleanups: new Set(),
    runDetached,
    counter: 0,
    reserved: 0,
    disposed: false,
    onSettled: undefined,
    onQuestion: undefined,
  };
}

function notify(state: ManagerState, id?: string) {
  const waiters = state.changeWaiters;
  state.changeWaiters = [];
  for (const waiter of waiters) waiter();
  for (const listener of Array.from(state.listeners)) {
    try {
      listener();
    } catch {}
  }
  if (!id) return;
  for (const listener of state.idListeners.get(id) ?? []) {
    try {
      listener();
    } catch {}
  }
}

function nextChange(state: ManagerState) {
  return Effect.callback<void>((resume) => {
    const waiter = () => resume(Effect.void);
    state.changeWaiters.push(waiter);
    return Effect.sync(() => {
      const index = state.changeWaiters.indexOf(waiter);
      if (index >= 0) state.changeWaiters.splice(index, 1);
    });
  });
}

function isActive(status: SubagentStatus) {
  return status === "running" || status === "paused";
}

function runningCount(state: ManagerState) {
  return [...state.entries.values()].filter((entry) => entry.snapshot.status === "running" || entry.restarting === true)
    .length;
}

function addInterest(state: ManagerState, ids: ReadonlyArray<string>) {
  for (const id of ids) state.waitInterest.set(id, (state.waitInterest.get(id) ?? 0) + 1);
}

function releaseInterest(state: ManagerState, ids: ReadonlyArray<string>) {
  for (const id of ids) {
    const count = (state.waitInterest.get(id) ?? 1) - 1;
    if (count <= 0) state.waitInterest.delete(id);
    else state.waitInterest.set(id, count);
  }
}

function closeEntryScope(entry: Entry) {
  return Scope.close(entry.scope, Exit.void).pipe(Effect.ignore);
}

function pruneSettled(state: ManagerState) {
  if (state.entries.size <= MAX_TRACKED) return;
  const candidates = [...state.entries.values()]
    .filter((entry) => !isActive(entry.snapshot.status) && !state.waitInterest.has(entry.snapshot.id))
    .sort((a, b) => (a.snapshot.settledAt ?? a.snapshot.createdAt) - (b.snapshot.settledAt ?? b.snapshot.createdAt));
  for (const entry of candidates) {
    if (state.entries.size <= MAX_TRACKED) break;
    state.entries.delete(entry.snapshot.id);
    const fiber = state.runDetached(closeEntryScope(entry));
    state.cleanups.add(fiber);
    fiber.addObserver(() => state.cleanups.delete(fiber));
  }
}

function clearLiveState(entry: Entry) {
  delete entry.snapshot.liveAssistant;
  entry.liveToolMap.clear();
  entry.snapshot.liveTools = [];
  entry.snapshot.queued = [];
  entry.snapshot.pendingQuestions = [];
}

function pause(entry: Entry) {
  entry.restarting = false;
  if (entry.snapshot.status !== "running") return;
  entry.snapshot.status = "paused";
  entry.snapshot.userInterrupts++;
  clearLiveState(entry);
}

function settle(state: ManagerState, entry: Entry, outcome: RunOutcome) {
  const snapshot = entry.snapshot;
  entry.restarting = false;
  if (!isActive(snapshot.status)) return;
  snapshot.settledAt = Date.now();
  switch (outcome._tag) {
    case "Completed":
      snapshot.status = "done";
      delete snapshot.errorText;
      snapshot.finalText = outcome.finalText;
      break;
    case "Failed":
      snapshot.status = "error";
      snapshot.errorText = bounded(outcome.errorText);
      snapshot.finalText = outcome.partialText ?? "";
      break;
    case "Interrupted":
      snapshot.status = "error";
      snapshot.errorText = "Run was aborted";
      snapshot.finalText = outcome.partialText ?? "";
      break;
  }
  clearLiveState(entry);
  const consumed = (state.waitInterest.get(snapshot.id) ?? 0) > 0;
  notify(state, snapshot.id);
  try {
    if (!state.disposed) state.onSettled?.(snapshot, consumed);
  } catch {}
  pruneSettled(state);
}

function foldEvent(state: ManagerState, entry: Entry, event: SubagentEvent) {
  const snapshot = entry.snapshot;
  snapshot.lastActivityAt = Date.now();
  switch (event._tag) {
    case "RunStarted":
      entry.restarting = false;
      snapshot.status = "running";
      delete snapshot.settledAt;
      delete snapshot.errorText;
      break;
    case "RunPaused":
      pause(entry);
      break;
    case "RunSettled":
      settle(state, entry, event.outcome);
      return;
    case "UserMessage":
      snapshot.transcript.push({ kind: "user", text: event.text });
      break;
    case "AssistantDelta": {
      const live = snapshot.liveAssistant ?? { text: "", thinking: "" };
      snapshot.liveAssistant =
        event.kind === "text"
          ? { ...live, text: live.text + event.delta }
          : { ...live, thinking: live.thinking + event.delta };
      break;
    }
    case "AssistantMessage":
      snapshot.transcript.push({ kind: "assistant", parts: event.parts });
      delete snapshot.liveAssistant;
      snapshot.turns++;
      break;
    case "ToolStart":
      entry.liveToolMap.set(event.toolId, {
        toolId: event.toolId,
        name: event.name,
        ...(event.argsPreview === undefined ? {} : { argsPreview: event.argsPreview }),
      });
      snapshot.liveTools = [...entry.liveToolMap.values()];
      break;
    case "ToolUpdate": {
      const current = entry.liveToolMap.get(event.toolId);
      if (current) {
        entry.liveToolMap.set(event.toolId, {
          ...current,
          ...(event.outputPreview === undefined ? {} : { outputPreview: event.outputPreview }),
        });
        snapshot.liveTools = [...entry.liveToolMap.values()];
      }
      break;
    }
    case "ToolEnd":
      entry.liveToolMap.delete(event.toolId);
      snapshot.liveTools = [...entry.liveToolMap.values()];
      snapshot.transcript.push({
        kind: "toolResult",
        toolId: event.toolId,
        name: event.name,
        isError: event.isError,
        ...(event.outputPreview === undefined ? {} : { outputPreview: event.outputPreview }),
      });
      break;
    case "QueueChanged":
      snapshot.queued = event.queued;
      break;
    case "QuestionAsked":
      snapshot.pendingQuestions.push(event.question);
      try {
        state.onQuestion?.(snapshot, event.question, (state.waitInterest.get(snapshot.id) ?? 0) > 0);
      } catch {}
      break;
    case "QuestionClosed":
      snapshot.pendingQuestions = snapshot.pendingQuestions.filter((question) => question.id !== event.questionId);
      break;
    case "OutputRestored":
      snapshot.finalText = event.finalText;
      break;
    case "UsageChanged": {
      const tokens = event.tokens ?? snapshot.usage.tokens;
      const contextWindow = event.contextWindow ?? snapshot.usage.contextWindow;
      snapshot.usage = {
        ...(tokens === undefined ? {} : { tokens }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      };
      if (event.cost !== undefined) snapshot.cost = event.cost;
      break;
    }
    case "MetaChanged":
      snapshot.meta = { ...snapshot.meta, ...event.meta };
      break;
  }
  notify(state, snapshot.id);
}

function spawn(state: ManagerState, spawnFn: SpawnFn, task: SpawnTask) {
  return Effect.gen(function* () {
    yield* Effect.suspend((): Effect.Effect<void, SpawnError | ConcurrencyLimitError> => {
      if (state.disposed)
        return new SpawnError({
          message: "Subagent manager is shutting down.",
        });
      if (runningCount(state) + state.reserved >= MAX_RUNNING)
        return new ConcurrencyLimitError({
          message: `Max ${MAX_RUNNING} subagents can run concurrently. Wait for one to finish (wait with ids) before spawning another.`,
        });
      state.reserved++;
      return Effect.void;
    });
    // Allocate the id before the backend starts, which can take variable time,
    // so concurrent spawns are numbered in call order.
    const id = `sa-${++state.counter}`;
    const doSpawn = Effect.gen(function* () {
      const scope = yield* Scope.make();
      const session = yield* Scope.provide(spawnFn(task), scope).pipe(
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
      if (state.disposed) {
        yield* Scope.close(scope, Exit.void);
        return yield* new SpawnError({
          message: "Subagent manager shut down while spawning.",
        });
      }
      const meta = yield* session.meta;
      const entry: Entry = {
        snapshot: {
          id,
          title: task.title,
          prompt: task.prompt,
          cwd: task.cwd,
          status: "running",
          createdAt: Date.now(),
          lastActivityAt: Date.now(),
          meta,
          usage: meta.contextWindow === undefined ? {} : { contextWindow: meta.contextWindow },
          cost: 0,
          transcript: [],
          liveTools: [],
          queued: [],
          pendingQuestions: [],
          compacting: false,
          finalText: "",
          turns: 0,
          userInterrupts: 0,
        },
        session,
        scope,
        liveToolMap: new Map(),
      };
      state.entries.set(id, entry);
      const pump = Stream.runForEach(session.events, (event) => Effect.sync(() => foldEvent(state, entry, event))).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (isActive(entry.snapshot.status))
              settle(state, entry, {
                _tag: "Failed",
                errorText: "Backend event stream ended unexpectedly",
              });
          }),
        ),
      );
      entry.pump = yield* Scope.provide(Effect.forkScoped(pump), scope);
      notify(state, id);
      return entry.snapshot as SubagentSnapshot;
    });
    return yield* doSpawn.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          state.reserved--;
          notify(state);
        }),
      ),
    );
  });
}

function restore(
  state: ManagerState,
  resumeFn: ResumeFn,
  records: ReadonlyArray<PersistedSubagent>,
  parent: ParentContext,
) {
  return Effect.forEach(
    records,
    (record) => {
      const sessionFilePath = record.meta.sessionFilePath;
      if (!sessionFilePath || state.entries.has(record.id)) return Effect.void;
      const work = Effect.gen(function* () {
        const scope = yield* Scope.make();
        const session = yield* Scope.provide(
          resumeFn(
            {
              prompt: record.prompt,
              title: record.title,
              cwd: record.cwd,
              parent,
            },
            sessionFilePath,
          ),
          scope,
        ).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
        const meta = yield* session.meta;
        const contextWindow = meta.contextWindow ?? record.meta.contextWindow;
        const entry: Entry = {
          snapshot: {
            id: record.id,
            title: record.title,
            prompt: record.prompt,
            cwd: record.cwd,
            status: record.status === "running" ? "paused" : record.status,
            createdAt: record.createdAt,
            lastActivityAt: record.settledAt ?? record.createdAt,
            ...(record.settledAt === undefined ? {} : { settledAt: record.settledAt }),
            ...(record.errorText === undefined ? {} : { errorText: record.errorText }),
            meta: { ...record.meta, ...meta },
            usage: {
              ...(record.contextTokens === undefined ? {} : { tokens: record.contextTokens }),
              ...(contextWindow === undefined ? {} : { contextWindow }),
            },
            cost: 0,
            transcript: [],
            liveTools: [],
            queued: [],
            pendingQuestions: [],
            compacting: false,
            finalText: record.finalText,
            turns: 0,
            userInterrupts: 0,
          },
          session,
          scope,
          liveToolMap: new Map(),
        };
        state.entries.set(record.id, entry);
        const pump = Stream.runForEach(session.events, (event) => Effect.sync(() => foldEvent(state, entry, event)));
        entry.pump = yield* Scope.provide(Effect.forkScoped(pump), scope);
        notify(state, record.id);
      });
      return work.pipe(Effect.ignore);
    },
    { concurrency: "unbounded", discard: true },
  );
}

function waitFor(state: ManagerState, ids: ReadonlyArray<string>, onPending?: (pending: string[]) => void) {
  return Effect.suspend(() => {
    const unique = [...new Set(ids)];
    addInterest(state, unique);
    return Effect.gen(function* () {
      while (true) {
        const pending = unique.filter((id) => {
          const snapshot = state.entries.get(id)?.snapshot;
          return snapshot !== undefined && isActive(snapshot.status) && snapshot.pendingQuestions.length === 0;
        });
        if (pending.length === 0) return;
        onPending?.(pending);
        yield* nextChange(state);
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          releaseInterest(state, unique);
          pruneSettled(state);
        }),
      ),
    );
  });
}

function abortEntry(state: ManagerState, entry: Entry) {
  return Effect.gen(function* () {
    if (!isActive(entry.snapshot.status)) return;
    const graceful = yield* entry.session.interrupt.pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.result);
    if (Result.isFailure(graceful)) {
      yield* Effect.sync(() => {
        settle(state, entry, { _tag: "Interrupted" });
        entry.snapshot.errorText = "Abort deadline exceeded; session was force-disposed";
        notify(state, entry.snapshot.id);
      });
      yield* closeEntryScope(entry).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore);
    }
  });
}

function cancel(state: ManagerState, ids: ReadonlyArray<string>) {
  return Effect.suspend(() => {
    const unique = [...new Set(ids)];
    const running = unique
      .map((id) => state.entries.get(id))
      .filter((entry): entry is Entry => entry !== undefined && isActive(entry.snapshot.status));
    const runningIds = running.map((entry) => entry.snapshot.id);
    addInterest(state, runningIds);
    const work = Effect.gen(function* () {
      yield* Effect.forEach(running, (entry) => abortEntry(state, entry), {
        concurrency: "unbounded",
      });
      while (running.some((entry) => isActive(entry.snapshot.status))) yield* nextChange(state);
    });
    return work.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          releaseInterest(state, runningIds);
          pruneSettled(state);
        }),
      ),
      Effect.map((): ReadonlyArray<CancelResult> =>
        unique.map((id) => {
          const snapshot = state.entries.get(id)?.snapshot;
          return {
            id,
            title: snapshot?.title ?? "?",
            status: snapshot?.status ?? "error",
            cancelled: runningIds.includes(id),
          };
        }),
      ),
    );
  });
}

function send(state: ManagerState, id: string, text: string) {
  return Effect.suspend((): Effect.Effect<void, SendError> => {
    const entry = state.entries.get(id);
    if (!entry || state.disposed)
      return new SendError({
        message: `Subagent "${id}" is no longer tracked.`,
      });
    if (entry.snapshot.compacting)
      return new SendError({ message: `Subagent "${id}" is compacting; send again when it finishes.` });
    if (entry.snapshot.status === "running") return entry.session.send(text);
    if (runningCount(state) + state.reserved >= MAX_RUNNING)
      return new SendError({
        message: `Max ${MAX_RUNNING} subagents can run concurrently; restarting "${id}" would exceed that.`,
      });
    entry.restarting = true;
    entry.snapshot.status = "running";
    delete entry.snapshot.settledAt;
    delete entry.snapshot.errorText;
    entry.snapshot.lastActivityAt = Date.now();
    notify(state, id);
    return entry.session.send(text).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          entry.restarting = false;
          entry.snapshot.status = "error";
          entry.snapshot.errorText = "Could not restart subagent";
          entry.snapshot.settledAt = Date.now();
          entry.snapshot.lastActivityAt = Date.now();
          notify(state, id);
        }),
      ),
    );
  });
}

/** Why a subagent cannot be compacted or removed now, if it cannot. */
function busyReason(entry: Entry) {
  const { snapshot } = entry;
  if (snapshot.compacting) return "It is compacting; retry when it finishes.";
  if (snapshot.pendingQuestions.length > 0)
    return "It is waiting for an answer to its question; answer it with subagent_message or cancel it first.";
  if (snapshot.status === "running" || entry.restarting)
    return "It is still running; wait for it to settle or cancel it first.";
  return undefined;
}

/** Pi's /compact wording for a branch with too little new context since the last compaction. */
const NOTHING_TO_COMPACT = /^(Already compacted|Nothing to compact)/;

function compactOne(state: ManagerState, id: string, instructions: string | undefined) {
  return Effect.suspend((): Effect.Effect<CompactResult> => {
    const entry = state.entries.get(id);
    if (!entry || state.disposed) return Effect.succeed({ id, title: id, errorText: "It is no longer tracked." });
    const { snapshot } = entry;
    const refused = (errorText: string) => Effect.succeed({ id, title: snapshot.title, errorText });
    const busy = busyReason(entry);
    if (busy) return refused(busy);
    snapshot.compacting = true;
    notify(state, id);
    return entry.session.compact(instructions).pipe(
      Effect.map((outcome): CompactResult => {
        if (outcome.estimatedTokensAfter !== undefined)
          snapshot.usage = { ...snapshot.usage, tokens: outcome.estimatedTokensAfter };
        return { id, title: snapshot.title, ...outcome };
      }),
      Effect.catch((error) =>
        refused(
          NOTHING_TO_COMPACT.test(error.message) ? "Not enough new context since the last compaction." : error.message,
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          snapshot.compacting = false;
          notify(state, id);
        }),
      ),
    );
  });
}

function removeOne(state: ManagerState, id: string) {
  return Effect.suspend((): Effect.Effect<RemoveResult> => {
    const entry = state.entries.get(id);
    if (!entry || state.disposed) return Effect.succeed({ id, title: id, errorText: "It is no longer tracked." });
    const title = entry.snapshot.title;
    const busy = busyReason(entry);
    if (busy) return Effect.succeed({ id, title, errorText: busy });
    state.entries.delete(id);
    notify(state, id);
    return closeEntryScope(entry).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore, Effect.as({ id, title }));
  });
}

function answerQuestion(state: ManagerState, id: string, question: SubagentQuestion, text: string) {
  return Effect.suspend((): Effect.Effect<SubagentQuestion, SendError> => {
    const entry = state.entries.get(id);
    if (!entry || !entry.snapshot.pendingQuestions.some((pending) => pending.id === question.id) || state.disposed)
      return new SendError({
        message: `Question "${question.id}" from subagent "${id}" is no longer pending.`,
      });
    return entry.session.answer(question.id, text).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          entry.snapshot.pendingQuestions = entry.snapshot.pendingQuestions.filter(
            (pending) => pending.id !== question.id,
          );
          notify(state, id);
        }),
      ),
      Effect.as(question),
    );
  });
}

function answer(state: ManagerState, id: string, text: string) {
  return Effect.suspend((): Effect.Effect<SubagentQuestion, SendError> => {
    const question = state.entries.get(id)?.snapshot.pendingQuestions[0];
    return question
      ? answerQuestion(state, id, question, text)
      : new SendError({ message: `Subagent "${id}" has no pending question.` });
  });
}

function message(state: ManagerState, id: string, text: string) {
  return Effect.suspend((): Effect.Effect<SubagentMessageResult, SendError> => {
    const question = state.entries.get(id)?.snapshot.pendingQuestions[0];
    return question
      ? answerQuestion(state, id, question, text).pipe(
          Effect.map((answered) => ({ kind: "answered" as const, question: answered })),
        )
      : send(state, id, text).pipe(Effect.as({ kind: "sent" as const }));
  });
}

function disposeAll(state: ManagerState) {
  return Effect.gen(function* () {
    state.disposed = true;
    const all = [...state.entries.values()];
    state.entries.clear();
    yield* Effect.forEach(all, (entry) => closeEntryScope(entry).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore), {
      concurrency: "unbounded",
    });
    yield* Effect.forEach(
      [...state.cleanups],
      (fiber) => Fiber.await(fiber).pipe(Effect.timeout(STOP_TIMEOUT_MS), Effect.ignore),
      { concurrency: "unbounded" },
    ).pipe(Effect.ignore);
    yield* Effect.sync(() => notify(state));
  });
}

function createView(state: ManagerState): SubagentReadModel {
  return {
    list: () => [...state.entries.values()].map((entry) => entry.snapshot),
    get: (id) => state.entries.get(id)?.snapshot,
    size: () => state.entries.size,
    subscribe: (listener) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    subscribeTo: (id, listener) => {
      let set = state.idListeners.get(id);
      if (!set) {
        set = new Set();
        state.idListeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) state.idListeners.delete(id);
      };
    },
    requestMessage: (id, text) => {
      state.runDetached(message(state, id, text).pipe(Effect.ignore));
    },
    requestAbort: (id) => {
      const entry = state.entries.get(id);
      if (entry) state.runDetached(abortEntry(state, entry).pipe(Effect.ignore));
    },
    setOnSettled: (hook) => {
      state.onSettled = hook;
    },
    setOnQuestion: (hook) => {
      state.onQuestion = hook;
    },
  };
}

const makeManager = (spawnFn: SpawnFn, resumeFn: ResumeFn) =>
  Effect.gen(function* () {
    const state = createManagerState(Effect.runForkWith(yield* Effect.context()));
    const view = createView(state);
    const dispose = disposeAll(state);
    return yield* Effect.addFinalizer(() => dispose).pipe(
      Effect.as(
        SubagentManager.of({
          spawn: (task) => spawn(state, spawnFn, task),
          restore: (records, parent) => restore(state, resumeFn, records, parent),
          reserveIds: (highest) =>
            Effect.sync(() => {
              state.counter = Math.max(state.counter, highest);
            }),
          waitFor: (ids, onPending) => waitFor(state, ids, onPending),
          cancel: (ids) => cancel(state, ids),
          compact: (ids, instructions) =>
            Effect.forEach([...new Set(ids)], (id) => compactOne(state, id, instructions), {
              concurrency: "unbounded",
            }),
          remove: (ids) =>
            Effect.forEach([...new Set(ids)], (id) => removeOne(state, id), { concurrency: "unbounded" }),
          message: (id, text) => message(state, id, text),
          send: (id, text) => send(state, id, text),
          answer: (id, text) => answer(state, id, text),
          open: (id) => state.entries.get(id)?.session.open?.pipe(Effect.as(true)) ?? Effect.succeed(false),
          get: (id) => Effect.sync(() => state.entries.get(id)?.snapshot),
          list: Effect.sync(() => [...state.entries.values()].map((entry) => entry.snapshot)),
          disposeAll: dispose,
          view,
        }),
      ),
    );
  });

export function makeSubagentManagerLayer(
  spawnFn: SpawnFn,
  resumeFn: ResumeFn = () => Effect.fail(new SpawnError({ message: "Restore is unavailable." })),
) {
  return Layer.effect(SubagentManager, makeManager(spawnFn, resumeFn));
}

export const SubagentManagerLive = makeSubagentManagerLayer(spawnPiSession, resumePiSession);

const rexBackend = makeTerminalBackend({
  host: rexHost(execRex, process.env.REX_SESSION ?? ""),
  piCommand: [process.execPath],
});
export const SubagentManagerRex = makeSubagentManagerLayer(rexBackend.spawn, rexBackend.resume);
