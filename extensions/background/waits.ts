// `wait` tool: wait for a delay, until a polled shell command meets a condition, or until listed
// background tasks (subagents, shells, waits) settle, without spending a model turn per check.
// A wait blocks by default and a steering message ends it early. With `blocking: false` in an
// interactive session it runs in the background, shows in the background picker, and wakes the
// agent with its result. Terminal subagents and non-interactive runs always block. Background waits
// survive /reload: they restart with the same ID and deadline. The first long `sleep` in a bash
// call each session gets a tip pointing to the tool.

import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  createLocalBashOperations,
  isBashToolResult,
  truncateTail,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { setTimeout as delay } from "node:timers/promises";
import { Type, type Static } from "typebox";
import { registerTransientSegment } from "../shared/footer-segments.ts";
import { toolCall } from "../shared/tool-call.ts";
import type { BackgroundHub } from "./src/hub.ts";
import { TASK_SECTION_SEPARATOR, untilAborted, type BackgroundTasks, type TaskKind } from "./src/tasks.ts";

// Longest delay a timer supports; longer ones fire at once.
const MAX_TIMER_MS = 2 ** 31 - 1;
const DEFAULT_INTERVAL_SECONDS = 30;
const MIN_INTERVAL_SECONDS = 5;
// Each check may run this long, so a check that starts just before the deadline still finishes.
const MAX_CHECK_MS = 120_000;
// Same exit code as `timeout(1)`.
const CHECK_TIMEOUT_EXIT_CODE = 124;
// Shell exit codes for "command not found" and "not executable"; retrying cannot succeed.
const UNRUNNABLE_EXIT_CODES = new Set([126, 127]);
const TIP_MIN_SLEEP_SECONDS = 30;
const SLEEP_UNITS = new Map([
  ["", 1],
  ["s", 1],
  ["m", 60],
  ["h", 3_600],
  ["d", 86_400],
]);
const SLEEP_PATTERN = /(?:^|[\s;&|(`'"/])sleep\s+(\d+(?:\.\d+)?)([smhd]?)(?=$|[\s;&|)>`'"])/g;
// Output kept per check; `until` sees only this tail.
const MAX_CHECK_OUTPUT_BYTES = 2 * DEFAULT_MAX_BYTES;
export const SLEEP_TIP =
  "Tip: to wait on CI, a deployment, or other external state, use the wait tool instead of sleep. Put the status check in `command` (and an output regex in `until`) so it polls without model turns, or omit `command` for a plain delay.";

/** Keep the last `maxBytes` (plus at most one chunk) of streamed output. */
export function outputTail(maxBytes: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  return {
    push(data: Buffer) {
      chunks.push(data);
      bytes += data.length;
      while (chunks.length > 1 && bytes - (chunks[0]?.length ?? 0) >= maxBytes) bytes -= chunks.shift()?.length ?? 0;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}

/** Total seconds slept by literal `sleep N` commands in a shell command. */
export function sleepSeconds(command: string): number {
  return [...command.matchAll(SLEEP_PATTERN)].reduce(
    (total, match) => total + Number(match[1]) * (SLEEP_UNITS.get(match[2] ?? "") ?? 0),
    0,
  );
}

export interface CheckResult {
  code: number;
  output: string;
}

export type WaitOutcome = "met" | "timeout" | "interrupted" | "unrunnable";

export interface WaitResult {
  outcome: WaitOutcome;
  checks: number;
  elapsedMs: number;
  last?: CheckResult | undefined;
}

export interface WaitOptions {
  /** Polled until it meets the condition; resolves with partial output when its signal aborts. Omit for a plain delay of `timeoutMs`, or an open-ended wait without one. */
  check?: ((signal: AbortSignal) => Promise<CheckResult>) | undefined;
  /** Matched against check output. Without it, the condition is exit code 0. */
  until?: RegExp | undefined;
  intervalMs: number;
  /** Stops polling after this long. Omit to wait until the condition is met or `interrupt` fires. */
  timeoutMs?: number | undefined;
  /** Cancels the wait with an error. */
  signal?: AbortSignal | undefined;
  /** When the wait began, if before this call; elapsed time and the timeout count from it. */
  startedAt?: number | undefined;
  /** Ends the wait early with the `interrupted` outcome. */
  interrupt: AbortSignal;
  onCheck?: ((result: CheckResult, checks: number) => void) | undefined;
}

/** Sleep for `ms` (forever when omitted); returns false when `interrupt` fires first and throws when `signal` aborts. */
async function pause(ms: number | undefined, interrupt: AbortSignal, signal?: AbortSignal): Promise<boolean> {
  try {
    const stop = signal ? AbortSignal.any([signal, interrupt]) : interrupt;
    while (ms === undefined) await delay(MAX_TIMER_MS, undefined, { signal: stop });
    await delay(ms, undefined, { signal: stop });
    return true;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (interrupt.aborted) return false;
    throw error;
  }
}

export async function waitFor(options: WaitOptions): Promise<WaitResult> {
  const { check, until, intervalMs, timeoutMs, signal, interrupt, onCheck } = options;
  const start = options.startedAt ?? Date.now();
  const elapsedMs = () => Date.now() - start;
  const remaining = () => (timeoutMs === undefined ? Infinity : timeoutMs - elapsedMs());

  if (!check) {
    const finished = await pause(timeoutMs === undefined ? undefined : Math.max(0, remaining()), interrupt, signal);
    return { outcome: finished ? "met" : "interrupted", checks: 0, elapsedMs: elapsedMs() };
  }

  let checks = 0;
  let last: CheckResult | undefined;
  for (;;) {
    if (interrupt.aborted) return { outcome: "interrupted", checks, elapsedMs: elapsedMs(), last };
    const checkTimeout = AbortSignal.timeout(MAX_CHECK_MS);
    const result = await check(AbortSignal.any([interrupt, checkTimeout, ...(signal ? [signal] : [])]));
    signal?.throwIfAborted();
    if (interrupt.aborted) return { outcome: "interrupted", checks, elapsedMs: elapsedMs(), last };
    last = checkTimeout.aborted
      ? { code: CHECK_TIMEOUT_EXIT_CODE, output: `${result.output}\n[check stopped after ${MAX_CHECK_MS / 1_000}s]` }
      : result;
    checks++;
    onCheck?.(last, checks);
    if (until ? until.test(last.output) : last.code === 0)
      return { outcome: "met", checks, elapsedMs: elapsedMs(), last };
    if (UNRUNNABLE_EXIT_CODES.has(last.code)) return { outcome: "unrunnable", checks, elapsedMs: elapsedMs(), last };
    if (remaining() <= 0) return { outcome: "timeout", checks, elapsedMs: elapsedMs(), last };
    if (!(await pause(Math.min(intervalMs, remaining()), interrupt, signal)))
      return { outcome: "interrupted", checks, elapsedMs: elapsedMs(), last };
  }
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1_000);
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  return [hours && `${hours}h`, minutes && `${minutes}m`, seconds && `${seconds}s`].filter(Boolean).join(" ") || "0s";
}

export function summarize(result: WaitResult): string {
  const elapsed = formatDuration(result.elapsedMs);
  const checks = `${result.checks} check${result.checks === 1 ? "" : "s"}`;
  const headline = !result.last
    ? result.outcome === "met"
      ? `Waited ${elapsed}.`
      : `Stopped waiting after ${elapsed}: a new user message arrived.`
    : {
        met: `Condition met after ${elapsed} (${checks}).`,
        timeout: `Timed out after ${elapsed} (${checks}); the condition was not met.`,
        interrupted: `Stopped waiting after ${elapsed} (${checks}): a new user message arrived.`,
        unrunnable: `Stopped: the command exited ${result.last.code}, so it was not found or not executable.`,
      }[result.outcome];
  if (!result.last) return headline;
  const output = truncateTail(result.last.output.trimEnd(), {
    maxBytes: DEFAULT_MAX_BYTES - 512,
    maxLines: DEFAULT_MAX_LINES,
  }).content;
  return `${headline}\nLast exit code: ${result.last.code}\n${output ? `Last output:\n${output}` : "No output."}`;
}

const toMs = (seconds: number, min: number) => Math.min(MAX_TIMER_MS, Math.max(min, seconds) * 1_000);

const WAIT_RESULT_MESSAGE = "wait-result";

/** Background waits handed from an extension instance to its replacement across /reload, by session ID. */
interface ReloadedWaits {
  nextId: number;
  waits: Array<Pick<BackgroundWait, "id" | "startedAt" | "params" | "cwd">>;
}
const RELOAD_KEY = Symbol.for("ava.pi.background.waits.reload");
const reloadedWaits = (): Map<string, ReloadedWaits> => {
  const globals = globalThis as typeof globalThis & { [RELOAD_KEY]?: Map<string, ReloadedWaits> };
  return (globals[RELOAD_KEY] ??= new Map());
};
const takeReloadedWaits = (sessionId: string) => {
  const reloaded = reloadedWaits().get(sessionId);
  reloadedWaits().delete(sessionId);
  return reloaded;
};

interface BackgroundWait {
  id: string;
  title: string;
  startedAt: number;
  /** The tool call that started it, to restart it after /reload. */
  params: WaitParams;
  cwd: string;
  controller: AbortController;
  checks: number;
  last?: CheckResult;
  /** Resolves with this wait's report section once it finishes or is cancelled. */
  done: Promise<string>;
  finish(section: string): void;
  /** Other waits currently waiting on this one; while any are, they receive its result instead of a message. */
  waiters: number;
}

function formatElapsed(ms: number) {
  return ms < 60_000 ? `${Math.floor(ms / 1_000)}s` : formatDuration(ms);
}

const WaitParameters = Type.Object({
  ids: Type.Optional(
    Type.Array(Type.String(), {
      maxItems: 64,
      description:
        'Task IDs to wait for, e.g. ["sa-1", "tr-2", "w-3"]. Settles when every task has settled; a subagent may instead ask a question. Not combinable with `command`.',
    }),
  ),
  command: Type.Optional(
    Type.String({
      description:
        "Shell command to poll, run in the current directory. Make it cheap and idempotent. Omit to wait on `ids`, for a delay, or with neither until cancelled. Not combinable with `ids`.",
    }),
  ),
  until: Type.Optional(
    Type.String({
      description:
        "JavaScript regex matched against the last 100KB of the command's combined stdout and stderr. Default: stop when the command exits 0. Only with `command`.",
    }),
  ),
  interval_seconds: Type.Optional(
    Type.Number({
      description: `Seconds between checks. Default ${DEFAULT_INTERVAL_SECONDS}, minimum ${MIN_INTERVAL_SECONDS}. Only with \`command\`.`,
    }),
  ),
  timeout_seconds: Type.Optional(
    Type.Number({
      description: `Maximum seconds to wait. Default: no timeout. With ids, tasks that settled in time are reported and the rest keep running. With command, no check starts after this and each check may run up to ${MAX_CHECK_MS / 1_000}s.`,
    }),
  ),
  blocking: Type.Optional(
    Type.Boolean({
      description:
        "Default true: block until the wait ends and return its result. Set false to return a wait ID at once and receive the result later as a message that starts a new turn. Ignored (always blocks) in subagents and non-interactive runs.",
    }),
  ),
  title: Type.Optional(
    Type.String({ description: 'Short label shown in the background task list, e.g. "PR 123 checks"' }),
  ),
});

type WaitParams = Static<typeof WaitParameters>;

function renderWaitCall(args: WaitParams, theme: Theme) {
  return toolCall(theme, "wait", {
    primary: args.title ?? args.ids?.join(" "),
    details: [
      args.timeout_seconds !== undefined && `timeout ${args.timeout_seconds}s`,
      args.interval_seconds !== undefined && `every ${args.interval_seconds}s`,
      args.until && `until /${args.until}/`,
      args.blocking === false && "background",
    ],
    body: args.command && `$ ${args.command}`,
  });
}

interface WaitPlan {
  check: WaitOptions["check"];
  until: RegExp | undefined;
  intervalMs: number;
  timeoutMs: number | undefined;
}

function planWait(
  params: { command?: string; until?: string; interval_seconds?: number; timeout_seconds?: number },
  cwd: string,
  shell: ReturnType<typeof createLocalBashOperations>,
): WaitPlan {
  let until: RegExp | undefined;
  try {
    until = params.until === undefined ? undefined : new RegExp(params.until, "m");
  } catch (error) {
    throw new Error(`Invalid until regex: ${String(error)}`, { cause: error });
  }
  const { command } = params;
  return {
    until,
    timeoutMs: params.timeout_seconds === undefined ? undefined : toMs(params.timeout_seconds, 1),
    intervalMs: toMs(params.interval_seconds ?? DEFAULT_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS),
    check: command
      ? async (runSignal: AbortSignal): Promise<CheckResult> => {
          const output = outputTail(MAX_CHECK_OUTPUT_BYTES);
          try {
            const { exitCode } = await shell.exec(command, cwd, {
              onData: (data) => output.push(data),
              signal: runSignal,
            });
            return { code: exitCode ?? 1, output: output.text() };
          } catch (error) {
            // The shell throws on abort after killing the process tree; waitFor decides what the abort means.
            if (runSignal.aborted) return { code: 1, output: output.text() };
            throw error;
          }
        }
      : undefined,
  };
}

interface WaitControl {
  signal?: AbortSignal | undefined;
  startedAt?: number | undefined;
  /** Ends the wait early with an `interrupted` outcome. */
  interrupt: AbortSignal;
  onCheck?: ((result: CheckResult, checks: number) => void) | undefined;
  onProgress?: (text: string) => void;
}

interface WaitReport {
  text: string;
  outcome: string;
  details: Record<string, unknown>;
}

interface WaitJob {
  title: string;
  /** What the wait ends on, for the start message. */
  until: string;
  run(control: WaitControl): Promise<WaitReport>;
}

const timeoutLabel = (timeoutMs: number | undefined) =>
  timeoutMs === undefined ? "no timeout" : `up to ${formatDuration(timeoutMs)}`;

const commandPlanJob = (plan: WaitPlan, title: string | undefined, command: string | undefined): WaitJob => ({
  title:
    title ||
    command?.slice(0, 60) ||
    (plan.timeoutMs === undefined ? "open-ended wait" : `${formatDuration(plan.timeoutMs)} delay`),
  until: timeoutLabel(plan.timeoutMs),
  async run({ signal, startedAt, interrupt, onCheck }) {
    const result = await waitFor({ ...plan, signal, startedAt, interrupt, onCheck });
    return {
      text: summarize(result),
      outcome: result.outcome,
      details: { outcome: result.outcome, checks: result.checks, elapsedMs: result.elapsedMs },
    };
  },
});

const tasksJob = (tasks: BackgroundTasks, ids: string[], title: string, timeoutMs: number | undefined): WaitJob => ({
  title,
  until: `${ids.join(", ")} settle; ${timeoutLabel(timeoutMs)}`,
  async run({ signal, startedAt = Date.now(), interrupt, onProgress }) {
    const remainingMs = timeoutMs === undefined ? undefined : Math.max(0, timeoutMs - (Date.now() - startedAt));
    const stop = AbortSignal.any([interrupt, ...(remainingMs === undefined ? [] : [AbortSignal.timeout(remainingMs)])]);
    const { text, pending } = await tasks.settle(ids, {
      signal: signal ?? new AbortController().signal,
      stop,
      onProgress,
    });
    if (pending.length === 0) return { text, outcome: "settled", details: { ids } };
    const headline = interrupt.aborted
      ? "Stopped waiting: a new user message arrived."
      : `Timed out after ${formatDuration(timeoutMs ?? 0)}.`;
    return {
      text: `${headline} Still running (they keep running): ${pending.join(", ")}.${text ? `\n\n${text}` : ""}`,
      outcome: interrupt.aborted ? "interrupted" : "timeout",
      details: { ids, pending },
    };
  },
});

/** Wake the agent with a background wait's result. */
function sendWaitResult(pi: ExtensionAPI, content: string, details: { id: string; title?: string; outcome: string }) {
  pi.sendMessage(
    { customType: WAIT_RESULT_MESSAGE, content, display: true, details },
    { deliverAs: "followUp", triggerTurn: true },
  );
}

function jobFor(
  tasks: BackgroundTasks,
  shell: ReturnType<typeof createLocalBashOperations>,
  params: WaitParams,
  cwd: string,
): WaitJob {
  const title = params.title?.trim();
  return params.ids
    ? tasksJob(
        tasks,
        tasks.group(params.ids).flatMap((group) => group.ids),
        title || `Wait for ${params.ids.join(", ").slice(0, 50)}`,
        params.timeout_seconds === undefined ? undefined : toMs(params.timeout_seconds, 1),
      )
    : commandPlanJob(planWait(params, cwd, shell), title, params.command);
}

/**
 * Register the `wait` tool. Terminal subagents pass `backgroundAvailable: false`: the parent only
 * sees child turns that its own messages started, so a wake-up message would never reach it.
 */
export function setupWaits(
  pi: ExtensionAPI,
  background: BackgroundHub,
  tasks: BackgroundTasks,
  options: { backgroundAvailable: boolean },
) {
  const shell = createLocalBashOperations();
  const interrupts = new Set<AbortController>();
  const waits = new Map<string, BackgroundWait>();
  /** Report sections of waits that finished while another wait was awaiting them. */
  const consumed = new Map<string, string>();
  const listeners = new Set<() => void>();
  let nextId = 1;
  let tipShown = false;
  let unregisterProvider: (() => void) | undefined;

  const refresh = () => {
    for (const listener of listeners) listener();
    registerTransientSegment(
      pi.events,
      "waits",
      waits.size === 0 ? null : { text: `${waits.size} waiting`, bg: "#8caaee", fg: "#1e2030" },
    );
  };
  const cancel = (id: string) => {
    const wait = waits.get(id);
    if (!wait) return undefined;
    wait.controller.abort();
    wait.finish(`## ${wait.id} "${wait.title}" was cancelled`);
    waits.delete(id);
    refresh();
    return wait;
  };
  const runsInBackground = (ctx: ExtensionContext, blocking: boolean | undefined) =>
    blocking === false && options.backgroundAvailable && ctx.hasUI;
  const taskKind: TaskKind = {
    name: "wait",
    has: (id) => waits.has(id),
    list: () =>
      [...waits.values()].map(
        (wait) =>
          `${wait.id} [running] "${wait.title}" (${formatElapsed(Date.now() - wait.startedAt)}${wait.last ? `, check ${wait.checks}: exit ${wait.last.code}` : ""})`,
      ),
    async cancel(ids) {
      return ids.map((id) => {
        const wait = cancel(id);
        return wait ? `Cancelled ${id} "${wait.title}".` : `${id} already finished.`;
      });
    },
    // A wait that finished while awaited delivers no message of its own, so report it here.
    async snapshot(ids) {
      const pending = ids.filter((id) => waits.has(id));
      const finished = ids
        .filter((id) => !pending.includes(id))
        .map((id) => {
          const section = consumed.get(id) ?? `## ${id} finished (its result arrives as its own message)`;
          consumed.delete(id);
          return section;
        });
      return { text: finished.join(TASK_SECTION_SEPARATOR), pending };
    },
    async settle(ids, signal) {
      const tracked = ids.flatMap((id) => waits.get(id) ?? []);
      for (const wait of tracked) wait.waiters++;
      try {
        const sections = await untilAborted(
          Promise.all(ids.map((id) => waits.get(id)?.done ?? Promise.resolve(`## ${id} (no longer running)`))),
          signal,
        );
        return sections.join(TASK_SECTION_SEPARATOR);
      } finally {
        for (const wait of tracked) wait.waiters--;
        if (!signal.aborted) for (const id of ids) consumed.delete(id);
      }
    },
  };
  tasks.register("waits", taskKind);

  pi.on("session_start", (event, ctx) => {
    tipShown = false;
    const reloaded = event.reason === "reload" ? takeReloadedWaits(ctx.sessionManager.getSessionId()) : undefined;
    if (reloaded) {
      nextId = Math.max(nextId, reloaded.nextId);
      for (const wait of reloaded.waits) {
        try {
          startBackgroundWait(jobFor(tasks, shell, wait.params, wait.cwd), wait);
        } catch (error) {
          // For example, a shell it waited on did not survive the reload.
          const reason = error instanceof Error ? error.message : String(error);
          sendWaitResult(pi, `Wait ${wait.id} stopped at /reload: ${reason}`, { id: wait.id, outcome: "error" });
        }
      }
    }
    unregisterProvider?.();
    unregisterProvider = background.registerProvider("waits", {
      label: "Waits",
      list: () =>
        [...waits.values()].map((wait) => ({
          id: wait.id,
          title: wait.title,
          status: "running" as const,
          elapsed: () => formatElapsed(Date.now() - wait.startedAt),
          meta: () => (wait.last ? [`check ${wait.checks}: exit ${wait.last.code}`] : []),
        })),
      subscribe(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      async openDetail(id, ctx) {
        const wait = waits.get(id);
        if (!wait) return;
        const last = wait.last ? `check ${wait.checks}, exit ${wait.last.code}` : "no checks yet";
        ctx.ui.notify(`${wait.id} "${wait.title}": ${last}`, "info");
      },
      kill: (id) => {
        cancel(id);
      },
    });
  });
  pi.on("session_shutdown", (event, ctx) => {
    unregisterProvider?.();
    unregisterProvider = undefined;
    if (event.reason === "reload" && waits.size > 0)
      reloadedWaits().set(ctx.sessionManager.getSessionId(), {
        nextId,
        waits: [...waits.values()].map(({ id, startedAt, params, cwd }) => ({ id, startedAt, params, cwd })),
      });
    for (const id of [...waits.keys()]) cancel(id);
    listeners.clear();
  });
  pi.on("tool_result", (event) => {
    if (tipShown || !isBashToolResult(event)) return;
    const { command } = event.input;
    if (typeof command !== "string" || sleepSeconds(command) < TIP_MIN_SLEEP_SECONDS) return;
    tipShown = true;
    return { content: [...event.content, { type: "text", text: SLEEP_TIP }] };
  });
  pi.on("input", (event) => {
    if (event.streamingBehavior !== "steer") return;
    for (const controller of interrupts) controller.abort();
  });

  const startBackgroundWait = (
    job: WaitJob,
    started: Pick<BackgroundWait, "params" | "cwd"> & Partial<Pick<BackgroundWait, "id" | "startedAt">>,
  ) => {
    const { promise: done, resolve: finish } = Promise.withResolvers<string>();
    const wait: BackgroundWait = {
      id: started.id ?? `w-${nextId++}`,
      title: job.title,
      startedAt: started.startedAt ?? Date.now(),
      params: started.params,
      cwd: started.cwd,
      controller: new AbortController(),
      checks: 0,
      done,
      finish,
      waiters: 0,
    };
    waits.set(wait.id, wait);
    refresh();
    const deliver = (content: string, outcome: string) => {
      const section = `## ${wait.id} "${wait.title}" finished\n${content}`;
      wait.finish(section);
      if (wait.waiters > 0) {
        consumed.set(wait.id, section);
        return;
      }
      sendWaitResult(pi, `Wait ${wait.id} "${wait.title}" finished.\n${content}`, {
        id: wait.id,
        title: wait.title,
        outcome,
      });
    };
    void job
      .run({
        signal: wait.controller.signal,
        startedAt: wait.startedAt,
        interrupt: new AbortController().signal,
        onCheck: (last, checks) => {
          wait.last = last;
          wait.checks = checks;
          refresh();
        },
      })
      .then(
        (report) => deliver(report.text, report.outcome),
        (error: unknown) => {
          if (!wait.controller.signal.aborted) deliver(`The wait failed: ${String(error)}`, "error");
        },
      )
      .finally(() => {
        if (waits.delete(wait.id)) refresh();
      });
    return wait;
  };

  pi.registerTool({
    name: "wait",
    label: "Wait",
    description:
      "Wait without spending model turns. With `command`, run it every `interval_seconds` until it exits 0 (or its output matches `until`). With `ids`, wait until every listed background task settles: a subagent (sa-N) settles or asks you a question, a shell (tr-N) exits, a wait (w-N) finishes; you get each one's result, exit status with an output tail, or summary. With neither, wait for `timeout_seconds`, or with no arguments until the wait is cancelled or, when blocking, a user message arrives. Provide at most one of `command` and `ids`; `until` and `interval_seconds` need `command`. `timeout_seconds` is optional; there is no default timeout. On timeout with `ids`, you get the tasks that settled and a list of those still running, which keep running. By default it blocks until the result is ready (a user message ends it early). With `blocking: false` it returns a wait ID immediately and delivers the result later as a message that starts a new turn; subagents and non-interactive runs always block.",
    promptSnippet: "Wait for a delay, a polled shell command, or background tasks (subagents, shells, waits) to settle",
    promptGuidelines: [
      'Use wait instead of `sleep` in bash when waiting on CI, deployments, or other external state; put the status check in `command` so polling costs no model turns. To watch a shell\'s output, poll its log, e.g. `command: "rg -q Listening <log path>"`.',
      "Subagent results and questions wake you automatically. Background shells do not; to be woken when one exits, use wait with its `ids`.",
      "Wait blocks by default, which suits short waits (under a minute or so) that your next step depends on. Use `blocking: false` for long waits (CI, deployments, long subagent work) or when talking with the user in between helps: end your turn or continue unrelated work, do not poll, and the result arrives later as a message that starts a new turn.",
    ],
    parameters: WaitParameters,
    renderCall: renderWaitCall,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      if (params.command !== undefined && params.ids !== undefined)
        throw new Error("Provide either command or ids, not both.");
      if (params.command === undefined && (params.until !== undefined || params.interval_seconds !== undefined))
        throw new Error(
          'until and interval_seconds apply only with command. To watch a shell\'s output, poll its log: command: "rg -q Listening <log path>".',
        );
      const job = jobFor(tasks, shell, params, ctx.cwd);

      if (runsInBackground(ctx, params.blocking)) {
        const wait = startBackgroundWait(job, { params, cwd: ctx.cwd });
        return {
          content: [
            {
              type: "text",
              text: `Started wait ${wait.id} "${job.title}" (${job.until}). Its result arrives as a message when it finishes; cancel it with background_tasks.`,
            },
          ],
          details: { id: wait.id, blocking: false },
        };
      }

      const interrupt = new AbortController();
      interrupts.add(interrupt);
      onUpdate?.({ content: [{ type: "text", text: `Waiting (${job.until})` }], details: undefined });
      try {
        const report = await job.run({
          signal,
          interrupt: interrupt.signal,
          onCheck: (last, checks) =>
            onUpdate?.({ content: [{ type: "text", text: `Check ${checks}: exit ${last.code}` }], details: undefined }),
          onProgress: (text) => onUpdate?.({ content: [{ type: "text", text }], details: undefined }),
        });
        return { content: [{ type: "text", text: report.text }], details: report.details };
      } finally {
        interrupts.delete(interrupt);
      }
    },
  });
}
