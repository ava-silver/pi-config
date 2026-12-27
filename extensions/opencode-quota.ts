/**
 * OpenCode Go quota meter: shows rolling (5h), weekly, and monthly usage as a footer segment while an
 * `opencode-go` or `opencode` model is active. Silently does nothing when the `opencode` CLI is missing or fails.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTransientSegment, type TransientSegment } from "./shared/footer-segments.ts";
import { isFiniteNumber, isRecord, isString } from "./shared/guards.ts";

type Window = { percent: number; limited: boolean; resetsAt: number | undefined };
type Budget = { name: string; percent: number; limited: boolean };
type Limits = {
  rolling: Window | undefined;
  weekly: Window | undefined;
  monthly: Window | undefined;
  budgets: Budget[];
};

const parseWindow = (value: unknown): Window | undefined =>
  isRecord(value) && isFiniteNumber(value.percent)
    ? {
        percent: value.percent,
        limited: value.limited === true,
        resetsAt: isFiniteNumber(value.resetsAt) ? value.resetsAt : undefined,
      }
    : undefined;

// The budget schema is not documented; accept entries with a numeric `percent` and ignore the rest.
const parseBudgets = (value: unknown): Budget[] =>
  (Array.isArray(value) ? (value as unknown[]) : []).flatMap((entry, index) => {
    if (!isRecord(entry) || !isFiniteNumber(entry.percent)) return [];
    const name = [entry.name, entry.id].find(isString) ?? `budget ${index + 1}`;
    return [{ name, percent: entry.percent, limited: entry.limited === true }];
  });

/** Parses `opencode api get /api/experimental/usage/limits` output. Returns undefined when there is no Go allowance. */
function parseLimits(stdout: string): Limits | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const data = isRecord(json) ? json.data : undefined;
  const go = isRecord(data) ? data.go : undefined;
  if (!isRecord(go)) return undefined;
  const limits = {
    rolling: parseWindow(go.rolling),
    weekly: parseWindow(go.weekly),
    monthly: parseWindow(go.monthly),
    budgets: parseBudgets(isRecord(data) ? data.budgets : undefined),
  };
  return limits.rolling || limits.weekly || limits.monthly ? limits : undefined;
}

// Same palette and thresholds as the Spotify quota footer segment (60% yellow, 85% red).
const GREEN = { bg: "#a6d189", fg: "#232634" };
const YELLOW = { bg: "#e5c890", fg: "#232634" };
const RED = { bg: "#e78284", fg: "#232634" };

const formatDuration = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes >= 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60}m` : `${minutes}m`;
};

/** Footer segment: `5h 7% | wk 35% | mo 17%`; a limited window reads `5h limited (resets 2h5m)`. */
function buildSegment(limits: Limits, now: number): TransientSegment {
  const windows = [
    ["5h", limits.rolling],
    ["wk", limits.weekly],
    ["mo", limits.monthly],
  ] as const;
  const parts = [
    ...windows.flatMap(([label, window]) => {
      if (!window) return [];
      if (!window.limited) return [`${label} ${Math.round(window.percent)}%`];
      const reset = window.resetsAt === undefined ? "" : ` (resets ${formatDuration(window.resetsAt - now)})`;
      return [`${label} limited${reset}`];
    }),
    ...limits.budgets.map(
      (budget) => `${budget.name} ${budget.limited ? "limited" : `${Math.round(budget.percent)}%`}`,
    ),
  ];
  const all = [...windows.map(([, window]) => window), ...limits.budgets];
  const peak = Math.max(0, ...all.map((entry) => entry?.percent ?? 0));
  const colors = all.some((entry) => entry?.limited) || peak >= 85 ? RED : peak >= 60 ? YELLOW : GREEN;
  return { text: parts.join(" | "), ...colors };
}

const isOpencodeProvider = (provider: string | undefined): boolean =>
  provider === "opencode-go" || provider === "opencode";

const SEGMENT_KEY = "opencode-quota";
const REFRESH_MS = 60_000;
const COMMAND_TIMEOUT_MS = 10_000;

export default function opencodeQuota(pi: ExtensionAPI): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let controller: AbortController | undefined;
  let limits: Limits | undefined;
  let inFlight = false;

  const show = () => registerTransientSegment(pi.events, SEGMENT_KEY, limits ? buildSegment(limits, Date.now()) : null);

  const refresh = async (): Promise<void> => {
    if (inFlight || !controller) return;
    inFlight = true;
    const { signal } = controller;
    try {
      const result = await pi.exec("opencode", ["api", "get", "/api/experimental/usage/limits"], {
        signal,
        timeout: COMMAND_TIMEOUT_MS,
      });
      if (signal.aborted) return;
      limits = result.code === 0 ? parseLimits(result.stdout) : undefined;
    } catch {
      limits = undefined;
    } finally {
      inFlight = false;
    }
    if (!signal.aborted) show();
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    controller?.abort();
    controller = undefined;
    limits = undefined;
    registerTransientSegment(pi.events, SEGMENT_KEY, null);
  };

  const start = () => {
    if (timer) return;
    controller = new AbortController();
    // Re-render on each tick so a shown reset countdown stays current; the CLI runs once per tick.
    timer = setInterval(() => void refresh(), REFRESH_MS);
    timer.unref();
    void refresh();
  };

  const sync = (provider: string | undefined, hasUI: boolean) =>
    hasUI && isOpencodeProvider(provider) ? start() : stop();

  pi.on("session_start", (_event, ctx) => sync(ctx.model?.provider, ctx.hasUI));
  pi.on("model_select", (event, ctx) => sync(event.model.provider, ctx.hasUI));
  pi.on("session_shutdown", stop);
}
