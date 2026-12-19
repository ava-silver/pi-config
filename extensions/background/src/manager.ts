/**
 * SubagentManager -- owns the registry of running/finished subagents.
 *
 * Each subagent is a SubagentSession (from a backend's spawn or resume) whose
 * events are folded into a mutable `SubagentSnapshot`. Closing a session kills
 * the underlying process or terminal.
 *
 * The manager also exposes a synchronous `SubagentReadModel` so the
 * imperative TUI components (which render synchronously) can read snapshots
 * and issue fire-and-forget commands.
 */

import type {
  EventSink,
  LiveToolState,
  ParentContext,
  PersistedSubagent,
  ResumeFn,
  RunOutcome,
  SpawnFn,
  SpawnTask,
  SubagentEvent,
  SubagentMeta,
  SubagentQuestion,
  SubagentSession,
  SubagentSnapshot,
  SubagentStatus,
  TranscriptItem,
} from "./domain.ts";
import { execRex, rexBackendAvailable, rexHost, rexSession } from "./backends/rex.ts";
import { resumePiSession, spawnPiSession } from "./backends/pi.ts";
import { makeTerminalBackend } from "./backends/terminal.ts";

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

/** Failed operations reject with an `Error` whose message is meant for the model. */
export interface SubagentManager {
  spawn(task: SpawnTask): Promise<SubagentSnapshot>;
  restore(records: ReadonlyArray<PersistedSubagent>, parent: ParentContext): Promise<void>;
  /** Number new subagents above `highest`, so ids from an earlier process are not reused. */
  reserveIds(highest: number): void;
  /**
   * Wait until all listed subagents are settled. Unknown ids are treated as
   * settled (the tool layer validates ids first). While waiting, settles for
   * these ids are marked "consumed". Aborting `signal` releases the interest,
   * leaves the subagents running, and rejects.
   */
  waitFor(ids: ReadonlyArray<string>, onPending?: (pending: string[]) => void, signal?: AbortSignal): Promise<void>;
  /** Cancel running subagents; resolves when they have settled. */
  cancel(ids: ReadonlyArray<string>): Promise<ReadonlyArray<CancelResult>>;
  /** Compact idle subagents concurrently; running ones are refused. */
  compact(ids: ReadonlyArray<string>, instructions?: string): Promise<ReadonlyArray<CompactResult>>;
  /** Stop tracking idle subagents and close their sessions; busy ones are refused. */
  remove(ids: ReadonlyArray<string>): Promise<ReadonlyArray<RemoveResult>>;
  message(id: string, text: string): Promise<SubagentMessageResult>;
  send(id: string, text: string): Promise<void>;
  answer(id: string, text: string): Promise<SubagentQuestion>;
  /** Show a subagent's terminal to the user. False for headless subagents, which have none. */
  open(id: string): Promise<boolean>;
  /** Close every session. Never rejects. */
  dispose(): Promise<void>;
  readonly view: SubagentReadModel;
}

// --- Implementation --------------------------------------------------------------

interface ManagerState {
  entries: Map<string, Entry>;
  waitInterest: Map<string, number>;
  listeners: Set<() => void>;
  changeWaiters: Array<() => void>;
  idListeners: Map<string, Set<() => void>>;
  cleanups: Set<Promise<void>>;
  pendingStarts: Set<Promise<unknown>>;
  counter: number;
  reserved: number;
  disposed: boolean;
  onSettled: ((snap: SubagentSnapshot, consumed: boolean) => void) | undefined;
  onQuestion: ((snap: SubagentSnapshot, question: SubagentQuestion, consumed: boolean) => void) | undefined;
}

function createManagerState(): ManagerState {
  return {
    entries: new Map(),
    waitInterest: new Map(),
    listeners: new Set(),
    changeWaiters: [],
    idListeners: new Map(),
    cleanups: new Set(),
    pendingStarts: new Set(),
    counter: 0,
    reserved: 0,
    disposed: false,
    onSettled: undefined,
    onQuestion: undefined,
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Resolves true when `promise` settles within `ms`, false at the deadline. Never rejects. */
async function settlesWithin(promise: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => true,
      ),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Event sink handed to a backend before its session exists. Events are
 * buffered until `attach`, drained in order, then forwarded directly.
 */
function bufferedSink() {
  const buffer: SubagentEvent[] = [];
  let target: EventSink | undefined;
  return {
    push: (event: SubagentEvent) => (target ? target(event) : void buffer.push(event)),
    attach(next: EventSink) {
      // Events folded during the drain can emit more; they join the buffer's tail.
      for (let event = buffer.shift(); event; event = buffer.shift()) next(event);
      target = next;
    },
  };
}

function notify(state: ManagerState, id?: string) {
  const waiters = state.changeWaiters;
  state.changeWaiters = [];
  for (const waiter of waiters) waiter();
  for (const listener of Array.from(state.listeners)) {
    try {
      listener();
    } catch {
      // A throwing listener must not break the manager.
    }
  }
  if (!id) return;
  for (const listener of state.idListeners.get(id) ?? []) {
    try {
      listener();
    } catch {
      // A throwing listener must not break the manager.
    }
  }
}

const WAIT_ABORTED = "Wait aborted. Subagents keep running.";

function nextChange(state: ManagerState, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(WAIT_ABORTED));
    const onAbort = () => {
      const index = state.changeWaiters.indexOf(waiter);
      if (index >= 0) state.changeWaiters.splice(index, 1);
      reject(new Error(WAIT_ABORTED));
    };
    const waiter = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    state.changeWaiters.push(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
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

/** Close a session within the stop deadline and register it so `dispose` waits for it. Never rejects. */
function closeSession(session: SubagentSession, state?: ManagerState) {
  const cleanup = settlesWithin(
    Promise.resolve().then(() => session.close()),
    STOP_TIMEOUT_MS,
  ).then(() => undefined);
  if (state) {
    state.cleanups.add(cleanup);
    void cleanup.finally(() => state.cleanups.delete(cleanup));
  }
  return cleanup;
}

function trackPendingStart<T>(state: ManagerState, promise: Promise<T>): Promise<T> {
  state.pendingStarts.add(promise);
  void promise.finally(() => state.pendingStarts.delete(promise)).catch(() => {});
  return promise;
}

function pruneSettled(state: ManagerState) {
  if (state.entries.size <= MAX_TRACKED) return;
  const candidates = [...state.entries.values()]
    .filter(
      (entry) =>
        !isActive(entry.snapshot.status) && !entry.snapshot.compacting && !state.waitInterest.has(entry.snapshot.id),
    )
    .sort((a, b) => (a.snapshot.settledAt ?? a.snapshot.createdAt) - (b.snapshot.settledAt ?? b.snapshot.createdAt));
  for (const entry of candidates) {
    if (state.entries.size <= MAX_TRACKED) break;
    state.entries.delete(entry.snapshot.id);
    closeSession(entry.session, state).catch(() => {});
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
  } catch {
    // A throwing observer must not break the manager.
  }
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
      } catch {
        // A throwing observer must not break the manager.
      }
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

function newSnapshot(id: string, task: SpawnTask, meta: SubagentMeta): MutableSnapshot {
  return {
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
  };
}

function restoredSnapshot(record: PersistedSubagent, meta: SubagentMeta): MutableSnapshot {
  const contextWindow = meta.contextWindow ?? record.meta.contextWindow;
  return {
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
  };
}

/** Register a started session and switch its sink from buffering to folding. */
function track(state: ManagerState, sink: ReturnType<typeof bufferedSink>, entry: Entry) {
  state.entries.set(entry.snapshot.id, entry);
  sink.attach((event) => foldEvent(state, entry, event));
  notify(state, entry.snapshot.id);
}

async function spawn(state: ManagerState, spawnFn: SpawnFn, task: SpawnTask): Promise<SubagentSnapshot> {
  // Check and reserve before the first await so concurrent spawns cannot race past the cap.
  if (state.disposed) throw new Error("Subagent manager is shutting down.");
  if (runningCount(state) + state.reserved >= MAX_RUNNING)
    throw new Error(
      `Max ${MAX_RUNNING} subagents can run concurrently. Wait for one to finish (wait with ids) before spawning another.`,
    );
  state.reserved++;
  // Allocate the id before the backend starts, which can take variable time,
  // so concurrent spawns are numbered in call order.
  const id = `sa-${++state.counter}`;
  return trackPendingStart(
    state,
    (async () => {
      try {
        const sink = bufferedSink();
        const session = await spawnFn(task, sink.push);
        if (state.disposed) {
          await closeSession(session, state);
          throw new Error("Subagent manager shut down while spawning.");
        }
        const entry: Entry = { snapshot: newSnapshot(id, task, session.meta()), session, liveToolMap: new Map() };
        track(state, sink, entry);
        return entry.snapshot;
      } finally {
        state.reserved--;
        notify(state);
      }
    })(),
  );
}

function restoreOne(state: ManagerState, resumeFn: ResumeFn, record: PersistedSubagent, parent: ParentContext) {
  const sessionFilePath = record.meta.sessionFilePath;
  if (!sessionFilePath || state.entries.has(record.id)) return Promise.resolve();
  return trackPendingStart(
    state,
    (async () => {
      const sink = bufferedSink();
      const task = { prompt: record.prompt, title: record.title, cwd: record.cwd, parent };
      const session = await resumeFn(task, sessionFilePath, sink.push);
      if (state.disposed || state.entries.has(record.id)) return closeSession(session, state);
      track(state, sink, { snapshot: restoredSnapshot(record, session.meta()), session, liveToolMap: new Map() });
    })(),
  );
}

async function waitFor(
  state: ManagerState,
  ids: ReadonlyArray<string>,
  onPending?: (pending: string[]) => void,
  signal?: AbortSignal,
) {
  const unique = [...new Set(ids)];
  addInterest(state, unique);
  try {
    while (true) {
      const pending = unique.filter((id) => {
        const snapshot = state.entries.get(id)?.snapshot;
        return snapshot !== undefined && isActive(snapshot.status) && snapshot.pendingQuestions.length === 0;
      });
      if (pending.length === 0) return;
      onPending?.(pending);
      await nextChange(state, signal);
    }
  } finally {
    releaseInterest(state, unique);
    pruneSettled(state);
  }
}

/** Stop a run, force-disposing its session when it misses the deadline or fails to settle. Never rejects. */
async function abortEntry(state: ManagerState, entry: Entry) {
  if (!isActive(entry.snapshot.status)) return;
  const settledInTime = await settlesWithin(entry.session.interrupt(), STOP_TIMEOUT_MS);
  if (state.disposed || !isActive(entry.snapshot.status)) return;
  settle(state, entry, { _tag: "Interrupted" });
  entry.snapshot.errorText = settledInTime
    ? "Run was aborted; session was force-disposed"
    : "Abort deadline exceeded; session was force-disposed";
  notify(state, entry.snapshot.id);
  await closeSession(entry.session);
}

async function cancel(state: ManagerState, ids: ReadonlyArray<string>): Promise<ReadonlyArray<CancelResult>> {
  const unique = [...new Set(ids)];
  const running = unique
    .map((id) => state.entries.get(id))
    .filter((entry): entry is Entry => entry !== undefined && isActive(entry.snapshot.status));
  const runningIds = running.map((entry) => entry.snapshot.id);
  addInterest(state, runningIds);
  try {
    await Promise.all(running.map((entry) => abortEntry(state, entry)));
    while (
      !state.disposed &&
      running.some((entry) => state.entries.get(entry.snapshot.id) === entry && isActive(entry.snapshot.status))
    )
      await nextChange(state);
  } finally {
    releaseInterest(state, runningIds);
    pruneSettled(state);
  }
  return unique.map((id) => {
    const snapshot = state.entries.get(id)?.snapshot;
    return {
      id,
      title: snapshot?.title ?? "?",
      status: snapshot?.status ?? "error",
      cancelled: runningIds.includes(id),
    };
  });
}

async function send(state: ManagerState, id: string, text: string) {
  const entry = state.entries.get(id);
  if (!entry || state.disposed) throw new Error(`Subagent "${id}" is no longer tracked.`);
  if (entry.snapshot.compacting) throw new Error(`Subagent "${id}" is compacting; send again when it finishes.`);
  if (entry.snapshot.status === "running") return entry.session.send(text);
  if (runningCount(state) + state.reserved >= MAX_RUNNING)
    throw new Error(`Max ${MAX_RUNNING} subagents can run concurrently; restarting "${id}" would exceed that.`);
  // Mark the restart before the first await so concurrent restarts count against the cap.
  entry.restarting = true;
  entry.snapshot.status = "running";
  delete entry.snapshot.settledAt;
  delete entry.snapshot.errorText;
  entry.snapshot.lastActivityAt = Date.now();
  notify(state, id);
  try {
    await entry.session.send(text);
  } catch (error) {
    entry.restarting = false;
    entry.snapshot.status = "error";
    entry.snapshot.errorText = "Could not restart subagent";
    entry.snapshot.settledAt = Date.now();
    entry.snapshot.lastActivityAt = Date.now();
    notify(state, id);
    throw error;
  }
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

/** Run `run` for each unique id concurrently; a rejection becomes `failed(id, error)`. */
async function settleEach<T>(
  ids: ReadonlyArray<string>,
  run: (id: string) => Promise<T>,
  failed: (id: string, error: unknown) => T,
) {
  const unique = [...new Set(ids)];
  const results = await Promise.allSettled(unique.map(run));
  return unique.map((id, index) => {
    const result = results[index];
    return result?.status === "fulfilled" ? result.value : failed(id, result?.reason);
  });
}

async function compactOne(state: ManagerState, id: string, instructions: string | undefined): Promise<CompactResult> {
  const entry = state.entries.get(id);
  if (!entry || state.disposed) return { id, title: id, errorText: "It is no longer tracked." };
  const { snapshot } = entry;
  const busy = busyReason(entry);
  if (busy) return { id, title: snapshot.title, errorText: busy };
  snapshot.compacting = true;
  notify(state, id);
  try {
    const outcome = await entry.session.compact(instructions);
    if (outcome.estimatedTokensAfter !== undefined)
      snapshot.usage = { ...snapshot.usage, tokens: outcome.estimatedTokensAfter };
    return { id, title: snapshot.title, ...outcome };
  } finally {
    snapshot.compacting = false;
    notify(state, id);
  }
}

function compactFailure(state: ManagerState, id: string, error: unknown): CompactResult {
  const message = errorMessage(error);
  return {
    id,
    title: state.entries.get(id)?.snapshot.title ?? id,
    errorText: NOTHING_TO_COMPACT.test(message) ? "Not enough new context since the last compaction." : message,
  };
}

async function removeOne(state: ManagerState, id: string): Promise<RemoveResult> {
  const entry = state.entries.get(id);
  if (!entry || state.disposed) return { id, title: id, errorText: "It is no longer tracked." };
  const title = entry.snapshot.title;
  const busy = busyReason(entry);
  if (busy) return { id, title, errorText: busy };
  state.entries.delete(id);
  notify(state, id);
  await closeSession(entry.session, state);
  return { id, title };
}

async function answerQuestion(state: ManagerState, id: string, question: SubagentQuestion, text: string) {
  const entry = state.entries.get(id);
  if (!entry || !entry.snapshot.pendingQuestions.some((pending) => pending.id === question.id) || state.disposed)
    throw new Error(`Question "${question.id}" from subagent "${id}" is no longer pending.`);
  await entry.session.answer(question.id, text);
  entry.snapshot.pendingQuestions = entry.snapshot.pendingQuestions.filter((pending) => pending.id !== question.id);
  notify(state, id);
  return question;
}

function answer(state: ManagerState, id: string, text: string) {
  const question = state.entries.get(id)?.snapshot.pendingQuestions[0];
  return question
    ? answerQuestion(state, id, question, text)
    : Promise.reject(new Error(`Subagent "${id}" has no pending question.`));
}

async function message(state: ManagerState, id: string, text: string): Promise<SubagentMessageResult> {
  const question = state.entries.get(id)?.snapshot.pendingQuestions[0];
  if (question) return { kind: "answered", question: await answerQuestion(state, id, question, text) };
  await send(state, id, text);
  return { kind: "sent" };
}

async function open(state: ManagerState, id: string) {
  const session = state.entries.get(id)?.session;
  if (!session?.open) return false;
  await session.open();
  return true;
}

async function disposeAll(state: ManagerState) {
  state.disposed = true;
  const all = [...state.entries.values()];
  state.entries.clear();
  await Promise.allSettled(all.map((entry) => closeSession(entry.session)));
  if (state.pendingStarts.size > 0) await settlesWithin(Promise.allSettled([...state.pendingStarts]), STOP_TIMEOUT_MS);
  await Promise.allSettled([...state.cleanups]);
  notify(state);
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
      message(state, id, text).catch(() => {});
    },
    requestAbort: (id) => {
      const entry = state.entries.get(id);
      if (entry) abortEntry(state, entry).catch(() => {});
    },
    setOnSettled: (hook) => {
      state.onSettled = hook;
    },
    setOnQuestion: (hook) => {
      state.onQuestion = hook;
    },
  };
}

export function createSubagentManager(
  spawnFn: SpawnFn,
  resumeFn: ResumeFn = () => Promise.reject(new Error("Restore is unavailable.")),
): SubagentManager {
  const state = createManagerState();
  return {
    spawn: (task) => spawn(state, spawnFn, task),
    restore: async (records, parent) => {
      await Promise.allSettled(records.map((record) => restoreOne(state, resumeFn, record, parent)));
    },
    reserveIds: (highest) => {
      state.counter = Math.max(state.counter, highest);
    },
    waitFor: (ids, onPending, signal) => waitFor(state, ids, onPending, signal),
    cancel: (ids) => cancel(state, ids),
    compact: (ids, instructions) =>
      settleEach(
        ids,
        (id) => compactOne(state, id, instructions),
        (id, error) => compactFailure(state, id, error),
      ),
    remove: (ids) =>
      settleEach(
        ids,
        (id) => removeOne(state, id),
        (id, error) => ({ id, title: id, errorText: errorMessage(error) }),
      ),
    message: (id, text) => message(state, id, text),
    send: (id, text) => send(state, id, text),
    answer: (id, text) => answer(state, id, text),
    open: (id) => open(state, id),
    dispose: () => disposeAll(state),
    view: createView(state),
  };
}

/** Subagents are interactive pi terminals when the parent runs in Rex. */
export const terminalBackendAvailable = () => rexBackendAvailable();

/** A manager on the Rex terminal backend inside Rex, otherwise on in-process pi sessions. */
export function createDefaultSubagentManager() {
  if (!rexBackendAvailable()) return createSubagentManager(spawnPiSession, resumePiSession);
  const backend = makeTerminalBackend({
    host: rexHost(execRex, rexSession(execRex)),
    piCommand: [process.execPath],
  });
  return createSubagentManager(backend.spawn, backend.resume);
}
