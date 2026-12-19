/**
 * Typed `pi.events` contract for powerline footer segments and background costs.
 *
 * Pi loads each extension with its own module instances, so extensions share
 * footer state through the event bus instead of module-level state.
 *
 *   registerTransientSegment(pi.events, "my-ext", { text: "⟳ loading", bg: "#81c8be", fg: "#232634" });
 *   registerTransientSegment(pi.events, "my-ext", null); // clear
 */

import type { EventBus } from "@earendil-works/pi-coding-agent";
import { isRecord } from "./guards.ts";

export type TransientSegment = {
  /** Visible text. Plain, except for spans built with `statusCounts`. Padded with spaces by the renderer. */
  text: string;
  /** Hex background color for the segment, e.g. "#81c8be". */
  bg: string;
  /** Hex foreground color for the text, e.g. "#232634". */
  fg: string;
};

/** Neutral pill colors for status counts, so each status color stands out. */
export const STATUS_PILL = { bg: "#414559", fg: "#c6d0f5" } as const;

const STATUS_COLORS = { running: "#8caaee", paused: "#e5c890", done: "#a6d189", failed: "#e78284" } as const;

const fgAnsi = (hex: string): string => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `\x1b[38;2;${r};${g};${b}m`;
};

const STATUS_ICONS = {
  running: "\u{F040A}",
  paused: "\u{F03E4}",
  done: "\u{F012C}",
  failed: "\u{F0156}",
} as const;

/** Colored icon + count for each nonzero status, e.g. "▶ 1  ✓ 4  ✗ 1". */
export function statusCounts(counts: Record<keyof typeof STATUS_ICONS, number>): string {
  return (Object.keys(STATUS_ICONS) as (keyof typeof STATUS_ICONS)[])
    .filter((status) => counts[status] > 0)
    .map(
      (status) => `${fgAnsi(STATUS_COLORS[status])}${STATUS_ICONS[status]} ${counts[status]}${fgAnsi(STATUS_PILL.fg)}`,
    )
    .join(" ");
}

const SEGMENT_CHANNEL = "footer-segments:segment";
const COST_CHANNEL = "footer-segments:background-cost";

/**
 * Register or clear a transient segment. Segments appear in insertion order,
 * left-to-right, before the built-in right-side segments (context %, time, cost).
 */
export function registerTransientSegment(events: EventBus, key: string, segment: TransientSegment | null): void {
  events.emit(SEGMENT_CHANNEL, { key, segment });
}

/** Register or clear a background task cost for inclusion in the main session cost. */
export function registerBackgroundCost(events: EventBus, key: string, cost: number | null): void {
  events.emit(COST_CHANNEL, { key, cost });
}

export interface FooterSegmentStore {
  readonly segments: ReadonlyMap<string, TransientSegment>;
  backgroundCost(key: string): number;
  dispose(): void;
}

const isSegment = (value: unknown): value is TransientSegment =>
  isRecord(value) && typeof value.text === "string" && typeof value.bg === "string" && typeof value.fg === "string";

const isKeyed = (value: unknown): value is Record<string, unknown> & { key: string } =>
  isRecord(value) && typeof value.key === "string";

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Collect segments and background costs emitted by other extensions. Used by the footer. */
export function createFooterSegmentStore(events: EventBus, onChange: () => void): FooterSegmentStore {
  const segments = new Map<string, TransientSegment>();
  const costs = new Map<string, number>();
  const unsubscribers = [
    events.on(SEGMENT_CHANNEL, (data) => {
      if (!isKeyed(data)) return;
      if (isSegment(data.segment)) segments.set(data.key, data.segment);
      else if (data.segment !== null || !segments.delete(data.key)) return;
      onChange();
    }),
    events.on(COST_CHANNEL, (data) => {
      if (!isKeyed(data)) return;
      if (isFiniteNumber(data.cost)) costs.set(data.key, data.cost);
      else if (data.cost !== null || !costs.delete(data.key)) return;
      onChange();
    }),
  ];
  return {
    segments,
    backgroundCost: (key) => costs.get(key) ?? 0,
    dispose: () => unsubscribers.forEach((unsubscribe) => unsubscribe()),
  };
}
