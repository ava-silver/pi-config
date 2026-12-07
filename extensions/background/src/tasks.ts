/**
 * Cross-kind access to background tasks (subagents, shells, waits) for the
 * `wait` and `background_tasks` tools. Each kind registers what it can do with
 * its own ids; the registry routes ids to the kind that owns them.
 */

import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";

export interface TaskKind {
  /** Name used in errors, e.g. "subagent". */
  readonly name: string;
  has(id: string): boolean;
  /** One line per task to show in `background_tasks list`. */
  list(): string[];
  /** Cancel the tasks; resolves with one report line per id once they have stopped. */
  cancel(ids: string[]): Promise<string[]>;
  /** Resolve with a report once every task has settled (a subagent may instead ask a question). Rejects when `signal` aborts; tasks keep running. */
  settle(ids: string[], signal: AbortSignal, onProgress?: (text: string) => void): Promise<string>;
  /**
   * Report the tasks that have settled now and list the ids still running. Takes over the
   * results `settle` would have consumed, so an interrupted `settle` loses none.
   */
  snapshot(ids: string[]): Promise<TaskSnapshot>;
  /** Subagent-only operations; kinds without them reject these actions. */
  compact?(ids: string[], instructions: string | undefined, signal: AbortSignal | undefined): Promise<string>;
  remove?(ids: string[]): Promise<string>;
}

export interface TaskSnapshot {
  /** Report for the settled tasks; empty when none settled. */
  text: string;
  /** Ids still running. */
  pending: string[];
}

export interface TaskGroup {
  kind: TaskKind;
  ids: string[];
}

export const TASK_SECTION_SEPARATOR = "\n\n---\n\n";

/** Rejects when `signal` aborts before `promise` settles. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Wait aborted. The tasks keep running."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export class BackgroundTasks {
  private readonly kinds = new Map<string, TaskKind>();

  register(key: string, kind: TaskKind): void {
    this.kinds.set(key, kind);
  }

  list(): string[] {
    return [...this.kinds.values()].flatMap((kind) => kind.list());
  }

  /** Deduplicates ids and groups them by owning kind, separating ids no kind owns. */
  partition(ids: ReadonlyArray<string>) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) throw new Error("Provide at least one task id.");
    const owners = unique.map((id) => [id, [...this.kinds.values()].find((kind) => kind.has(id))] as const);
    return {
      groups: [...new Set(owners.map(([, kind]) => kind))].flatMap((kind) =>
        kind ? [{ kind, ids: owners.filter(([, owner]) => owner === kind).map(([id]) => id) }] : [],
      ),
      unknown: owners.filter(([, kind]) => kind === undefined).map(([id]) => id),
    };
  }

  /** Like `partition`, but throws on ids no kind owns. */
  group(ids: ReadonlyArray<string>): TaskGroup[] {
    const { groups, unknown } = this.partition(ids);
    if (unknown.length > 0)
      throw new Error(
        `Unknown task id(s): ${unknown.join(", ")}. Use background_tasks with action "list" to see tasks.`,
      );
    return groups;
  }

  /**
   * Waits for all listed tasks. When `stop` fires first, reports the tasks that settled and lists
   * the rest as `pending`; they keep running. Rejects when `signal` (cancellation) aborts.
   */
  async settle(
    ids: ReadonlyArray<string>,
    options: { signal: AbortSignal; stop: AbortSignal; onProgress?: ((text: string) => void) | undefined },
  ): Promise<TaskSnapshot> {
    const { signal, stop, onProgress } = options;
    const both = AbortSignal.any([signal, stop]);
    const parts = await Promise.all(
      this.group(ids).map(async ({ kind, ids: kindIds }) => {
        try {
          return { text: await kind.settle(kindIds, both, onProgress), pending: [] };
        } catch (error) {
          if (signal.aborted || !stop.aborted) throw error;
          return kind.snapshot(kindIds);
        }
      }),
    );
    return {
      text: truncateHead(
        parts
          .map((part) => part.text)
          .filter(Boolean)
          .join(TASK_SECTION_SEPARATOR),
        { maxBytes: DEFAULT_MAX_BYTES - 512, maxLines: DEFAULT_MAX_LINES },
      ).content,
      pending: parts.flatMap((part) => part.pending),
    };
  }
}
