// `wait` tool: wait for a delay or until a polled shell command meets a condition, without
// spending a model turn per check. In interactive sessions a wait runs in the background, shows in
// the background picker, and wakes the agent with its result. Subagents and non-interactive runs
// block instead, and a steering message ends the wait early there. The first long `sleep` in a
// bash call each session gets a tip pointing to the tool.

import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  createLocalBashOperations,
  isBashToolResult,
  truncateTail,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { setTimeout as delay } from "node:timers/promises";
import { Type } from "typebox";
import { registerTransientSegment } from "../shared/footer-segments.ts";
import type { BackgroundHub } from "./src/hub.ts";

const DEFAULT_TIMEOUT_SECONDS = 600;
const MAX_TIMEOUT_SECONDS = 7_200;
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
  /** Polled until it meets the condition; resolves with partial output when its signal aborts. Omit for a plain delay of `timeoutMs`. */
  check?: ((signal: AbortSignal) => Promise<CheckResult>) | undefined;
  /** Matched against check output. Without it, the condition is exit code 0. */
  until?: RegExp | undefined;
  intervalMs: number;
  timeoutMs: number;
  /** Cancels the wait with an error. */
  signal?: AbortSignal | undefined;
  /** Ends the wait early with the `interrupted` outcome. */
  interrupt: AbortSignal;
  onCheck?: (result: CheckResult, checks: number) => void;
}

/** Sleep for `ms`; returns false when `interrupt` fires first and throws when `signal` aborts. */
async function pause(ms: number, interrupt: AbortSignal, signal?: AbortSignal): Promise<boolean> {
  try {
    await delay(ms, undefined, { signal: signal ? AbortSignal.any([signal, interrupt]) : interrupt });
    return true;
  } catch (error) {
    if (signal?.aborted) throw error;
    if (interrupt.aborted) return false;
    throw error;
  }
}

export async function waitFor(options: WaitOptions): Promise<WaitResult> {
  const { check, until, intervalMs, timeoutMs, signal, interrupt, onCheck } = options;
  const start = Date.now();
  const elapsedMs = () => Date.now() - start;
  const remaining = () => timeoutMs - elapsedMs();

  if (!check) {
    const finished = await pause(timeoutMs, interrupt, signal);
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

const clamp = (value: number | undefined, fallback: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value ?? fallback));

const WAIT_RESULT_MESSAGE = "wait-result";

interface BackgroundWait {
  id: string;
  title: string;
  startedAt: number;
  controller: AbortController;
  checks: number;
  last?: CheckResult;
}

function formatElapsed(ms: number) {
  return ms < 60_000 ? `${Math.floor(ms / 1_000)}s` : formatDuration(ms);
}

const WaitParameters = Type.Object({
  command: Type.Optional(
    Type.String({
      description:
        "Shell command to poll, run in the current directory. Make it cheap and idempotent. Omit for a plain delay.",
    }),
  ),
  until: Type.Optional(
    Type.String({
      description:
        "JavaScript regex matched against the last 100KB of the command's combined stdout and stderr. Default: stop when the command exits 0.",
    }),
  ),
  interval_seconds: Type.Optional(
    Type.Number({
      description: `Seconds between checks. Default ${DEFAULT_INTERVAL_SECONDS}, minimum ${MIN_INTERVAL_SECONDS}.`,
    }),
  ),
  timeout_seconds: Type.Optional(
    Type.Number({
      description: `Maximum seconds to wait; the delay itself when command is omitted. No check starts after this, and each check may run up to ${MAX_CHECK_MS / 1_000}s. Default ${DEFAULT_TIMEOUT_SECONDS}, maximum ${MAX_TIMEOUT_SECONDS}.`,
    }),
  ),
  background: Type.Optional(
    Type.Boolean({
      description:
        "Default true: return immediately and deliver the result later as a message that starts a new turn, so the user can keep talking to you. Set false to block until the result is ready. Ignored (always blocks) in subagents and non-interactive runs.",
    }),
  ),
  title: Type.Optional(
    Type.String({ description: 'Short label shown in the background task list, e.g. "PR 123 checks"' }),
  ),
});

interface WaitPlan {
  check: WaitOptions["check"];
  until: RegExp | undefined;
  intervalMs: number;
  timeoutMs: number;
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
    timeoutMs: clamp(params.timeout_seconds, DEFAULT_TIMEOUT_SECONDS, 1, MAX_TIMEOUT_SECONDS) * 1_000,
    intervalMs:
      clamp(params.interval_seconds, DEFAULT_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS, MAX_TIMEOUT_SECONDS) * 1_000,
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

/**
 * Register the `wait` tool. Terminal subagents pass `backgroundAvailable: false`: the parent only
 * sees child turns that its own messages started, so a background wake-up would never reach it.
 */
export function setupWaits(pi: ExtensionAPI, background: BackgroundHub, options: { backgroundAvailable: boolean }) {
  const shell = createLocalBashOperations();
  const interrupts = new Set<AbortController>();
  const waits = new Map<string, BackgroundWait>();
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
    if (!wait) return false;
    wait.controller.abort();
    waits.delete(id);
    refresh();
    return true;
  };
  const runsInBackground = (ctx: ExtensionContext, requested: boolean | undefined) =>
    (requested ?? true) && options.backgroundAvailable && ctx.hasUI;

  pi.on("session_start", () => {
    tipShown = false;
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
  pi.on("session_shutdown", () => {
    unregisterProvider?.();
    unregisterProvider = undefined;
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

  const startBackgroundWait = (plan: WaitPlan, title: string) => {
    const wait: BackgroundWait = {
      id: `w-${nextId++}`,
      title,
      startedAt: Date.now(),
      controller: new AbortController(),
      checks: 0,
    };
    waits.set(wait.id, wait);
    refresh();
    const deliver = (content: string, outcome: string) =>
      pi.sendMessage(
        {
          customType: WAIT_RESULT_MESSAGE,
          content: `Wait ${wait.id} "${wait.title}" finished.\n${content}`,
          display: true,
          details: { id: wait.id, title: wait.title, outcome },
        },
        { deliverAs: "followUp", triggerTurn: true },
      );
    void waitFor({
      ...plan,
      signal: wait.controller.signal,
      interrupt: new AbortController().signal,
      onCheck: (last, checks) => {
        wait.last = last;
        wait.checks = checks;
        refresh();
      },
    })
      .then(
        (result) => deliver(summarize(result), result.outcome),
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
      "Wait without spending model turns. With `command`, run it every `interval_seconds` until it exits 0 (or its output matches `until`); without `command`, wait `timeout_seconds`. By default it runs in the background: it returns a wait ID immediately and delivers the result later as a message that starts a new turn. With `background: false`, in subagents, and in non-interactive runs, it blocks and returns the result.",
    promptSnippet: "Wait for a delay or until a polled shell command meets a condition",
    promptGuidelines: [
      "Use wait instead of `sleep` in bash when waiting on CI, deployments, or other external state; put the status check in `command` so polling costs no model turns.",
      "Prefer background waits so the user can keep talking to you; after starting one, end your turn or continue unrelated work, and do not poll it. Use `background: false` only for waits under about 30 seconds that your very next step depends on, such as a local server starting.",
    ],
    parameters: WaitParameters,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const plan = planWait(params, ctx.cwd, shell);
      const title = params.title?.trim() || params.command?.slice(0, 60) || `${formatDuration(plan.timeoutMs)} delay`;

      if (runsInBackground(ctx, params.background)) {
        const wait = startBackgroundWait(plan, title);
        return {
          content: [
            {
              type: "text",
              text: `Started wait ${wait.id} "${title}" (up to ${formatDuration(plan.timeoutMs)}). Its result arrives as a message when it finishes; cancel it with wait_cancel.`,
            },
          ],
          details: { id: wait.id, background: true },
        };
      }

      const interrupt = new AbortController();
      interrupts.add(interrupt);
      onUpdate?.({
        content: [{ type: "text", text: `Waiting up to ${formatDuration(plan.timeoutMs)}` }],
        details: undefined,
      });
      try {
        const result = await waitFor({
          ...plan,
          signal,
          interrupt: interrupt.signal,
          onCheck: (last, checks) =>
            onUpdate?.({ content: [{ type: "text", text: `Check ${checks}: exit ${last.code}` }], details: undefined }),
        });
        return {
          content: [{ type: "text", text: summarize(result) }],
          details: { outcome: result.outcome, checks: result.checks, elapsedMs: result.elapsedMs },
        };
      } finally {
        interrupts.delete(interrupt);
      }
    },
  });

  pi.registerTool({
    name: "wait_cancel",
    label: "Cancel Waits",
    description: "Cancel one or more background waits started by the wait tool. Cancelled waits deliver no result.",
    parameters: Type.Object({
      ids: Type.Array(Type.String(), { description: 'Wait IDs to cancel, e.g. ["w-1"]', maxItems: 64 }),
    }),
    async execute(_toolCallId, params) {
      const lines = [...new Set(params.ids)].map((id) =>
        cancel(id) ? `Cancelled ${id}.` : `${id} is not running. Running: ${[...waits.keys()].join(", ") || "none"}.`,
      );
      return { content: [{ type: "text", text: lines.join("\n") }], details: { ids: params.ids } };
    },
  });
}
