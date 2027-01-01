/**
 * Subagents -- spawn background pi subagents, each with its own context
 * window: a headless in-process agent session, or, when this pi runs in a
 * Rex terminal, an interactive pi in its own terminal (src/backends/terminal.ts).
 *
 * Tools (for the parent LLM):
 * - subagent_spawn: start work in the background and return an id immediately
 *   (prompt, name, working_dir, model, reasoning_effort). Max 16 running at once.
 * - subagent_message: answer a pending question or steer/continue a subagent.
 *
 * Waiting for, listing, cancelling, compacting, and removing subagents go
 * through the `wait` and `background_tasks` tools (waits.ts, tasks.ts); this
 * file registers the subagent side of them.
 *
 * Subagent results are delivered automatically when they settle. The parent
 * can message, inspect, wait for, or cancel them. `/background` opens the
 * shared task picker and takeover view.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
  MessageRenderer,
} from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  getMarkdownTheme,
  truncateHead,
} from "@earendil-works/pi-coding-agent";
import { Box, Markdown, MouseRegion, Spacer, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  formatElapsed,
  REASONING_EFFORTS,
  type ReasoningEffort,
  type PersistedSubagent,
  type SubagentSnapshot,
  type TranscriptItem,
} from "./src/domain.ts";
import { COMPACT_ROW } from "../shared/compact-row.ts";
import { toolCall } from "../shared/tool-call.ts";
import { formatCompactTokens, formatContextUtilization } from "../shared/context-utilization.ts";
import { processIsRunning, unwrapParentMessage } from "./src/channel.ts";
import {
  registerBackgroundCost,
  registerTransientSegment,
  STATUS_PILL,
  statusCounts,
} from "../shared/footer-segments.ts";
import { resolveChildModel, resolveStandaloneChildProjectTrust } from "../shared/child-session.ts";
import {
  createDefaultSubagentManager,
  MAX_TRACKED,
  type SubagentManager,
  terminalBackendAvailable,
} from "./src/manager.ts";
import {
  buildSubagentQuestionMessage,
  buildSubagentResultMessage,
  buildSubagentSpawnResult,
  buildSubagentSpawnToolDescription,
  type ScopedModelOption,
  SUBAGENT_MESSAGE_PARAMETER_DESCRIPTIONS,
  SUBAGENT_MESSAGE_TOOL_DESCRIPTION,
  SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS,
  SUBAGENT_SPAWN_PROMPT_GUIDELINES,
  SUBAGENT_SPAWN_PROMPT_SNIPPET,
} from "./src/prompt.ts";
import { createDeferredResultDelivery } from "./src/result-delivery.ts";
import { openTakeoverView } from "./src/ui/takeover.ts";
import type { BackgroundHub } from "./src/hub.ts";
import { isRecord } from "../shared/guards.ts";
import { isString } from "./src/guards.ts";
import { TASK_SECTION_SEPARATOR, type BackgroundTasks, type TaskKind, untilAborted } from "./src/tasks.ts";

const SUBAGENT_OUTPUT_MAX_BYTES = 24 * 1024;
const WAIT_OUTPUT_MAX_BYTES = 48 * 1024;
const WAIT_PER_AGENT_MAX_BYTES = 16 * 1024;
const SUBAGENT_STATE_ENTRY = "background-subagent-state";
const SAVED_SESSIONS_KEY: unique symbol = Symbol.for("pi.background-subagents.saved-sessions.v2");
/** Where the extension saved subagents across /reload before managers returned promises. */
const LEGACY_SAVED_SESSIONS_KEY: unique symbol = Symbol.for("pi.background-subagents.saved-sessions");
const RECONNECT_PROMPT =
  "The parent Pi process interrupted your previous run. Continue the original task from the current session state. Do not repeat work that is already complete.";

interface PersistedReset {
  readonly version: 1;
  readonly reset: true;
}

interface PersistedRemoval {
  readonly version: 1;
  readonly id: string;
  readonly removed: true;
}

interface SavedSession {
  manager: SubagentManager | undefined;
  resultDelivery: ReturnType<typeof createDeferredResultDelivery<SubagentSnapshot>>;
  persistedSignatures: Map<string, string>;
}

function savedSessionRegistry() {
  const globals = globalThis as typeof globalThis & { [SAVED_SESSIONS_KEY]?: Map<string, SavedSession> };
  return (globals[SAVED_SESSIONS_KEY] ??= new Map());
}

interface LegacySavedSession {
  readonly runtime?: { dispose(): Promise<void> };
}

/**
 * Close subagents that an older version of this extension saved across
 * /reload, for `sessionId` or for every session. Their manager API is
 * incompatible with this version.
 */
async function disposeLegacySavedSessions(sessionId?: string): Promise<boolean> {
  const globals = globalThis as typeof globalThis & {
    [LEGACY_SAVED_SESSIONS_KEY]?: Map<string, LegacySavedSession>;
  };
  const legacy = globals[LEGACY_SAVED_SESSIONS_KEY];
  if (!legacy) return false;
  const ids = sessionId === undefined ? [...legacy.keys()] : [sessionId];
  const saved = ids.flatMap((id) => legacy.get(id) ?? []);
  if (saved.length === 0) return false;
  for (const id of ids) legacy.delete(id);
  await Promise.allSettled(saved.map((entry) => entry.runtime?.dispose() ?? Promise.resolve()));
  return true;
}

export function hasLiveSubagentOwner(records: Iterable<PersistedSubagent>, ignorePid?: number): boolean {
  return [...records].some(
    (record) => record.status === "running" && record.ownerPid !== ignorePid && processIsRunning(record.ownerPid),
  );
}

const isRestorable = (data: unknown): data is PersistedSubagent =>
  isRecord(data) && isString(data.id) && isRecord(data.meta) && isString(data.meta.sessionFilePath);

/**
 * Subagent records to restore from a session branch, after resets and
 * removals, and the highest id number ever recorded there.
 */
export function restorableSubagents(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>) {
  const records = new Map<string, PersistedSubagent>();
  let highestId = 0;
  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== SUBAGENT_STATE_ENTRY) continue;
    const { data } = entry;
    if (!isRecord(data) || data.version !== 1) continue;
    const id = isString(data.id) ? data.id : undefined;
    highestId = Math.max(highestId, Number(/^sa-(\d+)$/.exec(id ?? "")?.[1] ?? 0));
    if (data.reset === true) records.clear();
    else if (data.removed === true && id !== undefined) records.delete(id);
    else if (isRestorable(data)) records.set(data.id, data);
  }
  return { records, highestId };
}

function describeSubagent(snap: SubagentSnapshot) {
  const details = [
    snap.meta.modelLabel ?? "?",
    formatContextUtilization(snap.usage),
    formatElapsed(snap),
    snap.cwd,
  ].filter(Boolean);
  const status = snap.pendingQuestions.length > 0 ? "waiting for answer" : snap.status;
  return `${snap.id} [${status}] "${snap.title}" (${details.join(", ")})`;
}

const PROGRESS_PREVIEW_MAX_CHARS = 80;

function singleLinePreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= PROGRESS_PREVIEW_MAX_CHARS) return flat;
  return `${flat.slice(0, PROGRESS_PREVIEW_MAX_CHARS - 1)}…`;
}

function assistantTextPreview(item: Extract<TranscriptItem, { kind: "assistant" }>): string {
  return singleLinePreview(
    item.parts
      .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
      .map((part) => part.text)
      .join(" "),
  );
}

/** Summarizes follow-up/user messages (and any reply while active) beyond the initial prompt. */
function describeMessageTraffic(snap: SubagentSnapshot): string[] {
  const userEntries = snap.transcript.flatMap((item, index) => (item.kind === "user" ? [{ index, item }] : []));
  if (userEntries.length <= 1) return [];
  const firstUser = userEntries[0];
  const lastUser = userEntries.at(-1);
  if (!firstUser || !lastUser) return [];

  const terminalProtocol = unwrapParentMessage(firstUser.item.text) !== undefined;
  const unwrapped = unwrapParentMessage(lastUser.item.text);
  const lastSource = terminalProtocol ? (unwrapped !== undefined ? "parent" : "user") : "follow-up";
  const lastPreview = singleLinePreview(unwrapped ?? lastUser.item.text);
  const count = userEntries.length - 1;
  const messageSummary =
    count === 1
      ? `1 ${lastSource} message: "${lastPreview}"`
      : `${count} messages (last ${lastSource}: "${lastPreview}")`;

  if (snap.status !== "running" && snap.status !== "paused") return [messageSummary];
  const replyAfter = snap.transcript
    .slice(lastUser.index + 1)
    .findLast(
      (item): item is Extract<TranscriptItem, { kind: "assistant" }> =>
        item.kind === "assistant" && item.parts.some((part) => part.type === "text" && part.text.trim().length > 0),
    );
  const replyText = replyAfter ? assistantTextPreview(replyAfter) : "";
  return replyText ? [messageSummary, `last reply: "${replyText}"`] : [messageSummary];
}

/** One line per subagent: header plus current activity, user interrupts, follow-up traffic, errors, and pending question. */
export function describeSubagentProgress(snap: SubagentSnapshot) {
  const liveTool = snap.liveTools.at(-1);
  const activity = liveTool
    ? `running ${liveTool.name}${liveTool.argsPreview ? ` -- ${liveTool.argsPreview}` : ""}`
    : snap.queued.length > 0
      ? "processing queued parent message"
      : snap.compacting
        ? "compacting"
        : undefined;
  const interrupts =
    snap.userInterrupts > 0
      ? `${snap.userInterrupts} user interrupt${snap.userInterrupts === 1 ? "" : "s"}`
      : undefined;
  const question = snap.pendingQuestions[0];
  return [
    describeSubagent(snap),
    snap.errorText && `error: ${snap.errorText}`,
    activity,
    interrupts,
    ...describeMessageTraffic(snap),
    question && `question: ${question.text}`,
  ]
    .filter(Boolean)
    .join(" | ");
}

/** Deduplicates ids and rejects unknown ones, listing the known ids for recovery. */
function requireKnownIds(manager: SubagentManager, ids: ReadonlyArray<string>) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new Error("Provide at least one subagent id.");
  const unknown = unique.filter((id) => !manager.view.get(id));
  if (unknown.length > 0) {
    const known = manager.view.list().map((snap) => snap.id);
    throw new Error(`Unknown subagent id(s): ${unknown.join(", ")}. Known: ${known.join(", ") || "none"}.`);
  }
  return unique;
}

/** A batch operation's text, thrown as a tool error when every id failed. */
function batchText<T extends { errorText?: string }>(report: ReadonlyArray<T>, lines: string[]) {
  const text = lines.join("\n");
  if (report.every((entry) => entry.errorText !== undefined)) throw new Error(text);
  return text;
}

function truncatedOutput(snap: SubagentSnapshot, maxBytes = SUBAGENT_OUTPUT_MAX_BYTES): string {
  const output = snap.finalText || "(no output)";
  const truncation = truncateHead(output, {
    maxBytes: Math.min(maxBytes, DEFAULT_MAX_BYTES),
    maxLines: Math.min(600, DEFAULT_MAX_LINES),
  });
  let text = truncation.content;
  if (truncation.truncated) {
    text += `\n\n[Output truncated: ${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)} shown. Full transcript in session file: ${snap.meta.sessionFilePath ?? "?"}]`;
  }
  return text;
}

interface SubagentController {
  getManager(): SubagentManager;
  getView(): SubagentManager["view"] | undefined;
  consumeResults(ids: string[]): void;
  /** Drop removed subagents' undelivered results and keep them out of session restore. */
  forget(ids: string[]): void;
  start(ctx: ExtensionContext): Promise<void>;
  shutdown(preserve: boolean): Promise<void>;
  flushResults(): void;
}

function createSubagentController(pi: ExtensionAPI): SubagentController {
  let manager: SubagentManager | undefined;
  let sessionContext: ExtensionContext | undefined;
  let sessionId: string | undefined;
  let ui: ExtensionUIContext | undefined;
  let unsubStatus: (() => void) | undefined;
  let costKey: string | undefined;
  let resultDelivery = createDeferredResultDelivery<SubagentSnapshot>();
  let persistedSignatures = new Map<string, string>();
  const savedSessions = savedSessionRegistry();

  const updateStatus = (connected: SubagentManager) => {
    const subs = connected.view.list();
    for (const snap of subs) {
      if (!sessionContext || !snap.meta.sessionFilePath) continue;
      const record: PersistedSubagent = {
        version: 1,
        ownerPid: process.pid,
        id: snap.id,
        title: snap.title,
        prompt: snap.prompt,
        cwd: snap.cwd,
        status: snap.status,
        createdAt: snap.createdAt,
        ...(snap.settledAt === undefined ? {} : { settledAt: snap.settledAt }),
        ...(snap.errorText === undefined ? {} : { errorText: snap.errorText }),
        finalText: snap.finalText,
        // Occupancy changes every turn; record it only while idle to keep state entries rare.
        ...(snap.status === "running" || snap.usage.tokens === undefined ? {} : { contextTokens: snap.usage.tokens }),
        meta: snap.meta,
      };
      const signature = JSON.stringify(record);
      if (persistedSignatures.get(snap.id) === signature) continue;
      persistedSignatures.set(snap.id, signature);
      pi.appendEntry(SUBAGENT_STATE_ENTRY, record);
    }
    if (costKey)
      registerBackgroundCost(
        pi.events,
        costKey,
        subs.reduce((total, snap) => total + snap.cost, 0),
      );
    if (!ui) return;
    if (subs.length === 0) {
      registerTransientSegment(pi.events, "subagents", null);
      return;
    }
    const running = subs.filter((snap) => snap.status === "running").length;
    const paused = subs.filter((snap) => snap.status === "paused").length;
    const failed = subs.filter((snap) => snap.status === "error").length;
    const done = subs.length - running - paused - failed;
    registerTransientSegment(pi.events, "subagents", {
      text: `\u{F06A9} ${statusCounts({ running, paused, done, failed })}`,
      ...STATUS_PILL,
    });
  };
  const deliverResult = (snap: SubagentSnapshot) => {
    if (snap.status === "paused") return;
    pi.sendMessage(
      {
        customType: "subagent-result",
        content: buildSubagentResultMessage({
          id: snap.id,
          title: snap.title,
          status: snap.status,
          ...(snap.errorText === undefined ? {} : { errorText: snap.errorText }),
          output: truncatedOutput(snap),
        }),
        display: true,
        details: { id: snap.id, title: snap.title, status: snap.status },
      },
      { deliverAs: "followUp", triggerTurn: true },
    );
  };
  const flushResults = () => {
    for (const snap of resultDelivery.drain()) {
      const current = manager?.view.get(snap.id);
      if (current && (current.status === "running" || current.status === "paused")) continue;
      deliverResult(snap);
    }
  };
  const deliverQuestion = (
    snap: SubagentSnapshot,
    question: SubagentSnapshot["pendingQuestions"][number],
    consumed: boolean,
  ) => {
    if (consumed) return;
    pi.sendMessage(
      {
        customType: "subagent-question",
        content: buildSubagentQuestionMessage({
          id: snap.id,
          title: snap.title,
          question: question.text,
        }),
        display: true,
        details: { id: snap.id, title: snap.title, questionId: question.id },
      },
      { deliverAs: "steer", triggerTurn: true },
    );
  };
  const onSettled = (snap: SubagentSnapshot, consumed: boolean) => {
    if (consumed) {
      resultDelivery.consume([snap.id]);
      return;
    }
    resultDelivery.defer({ ...snap, meta: { ...snap.meta } });
    if (sessionContext?.isIdle()) flushResults();
  };
  const connectManager = (connected: SubagentManager) => {
    connected.view.setOnSettled(onSettled);
    connected.view.setOnQuestion(deliverQuestion);
    unsubStatus?.();
    unsubStatus = connected.view.subscribe(() => updateStatus(connected));
    updateStatus(connected);
    return connected;
  };
  const getManager = () => (manager ??= connectManager(createDefaultSubagentManager()));

  return {
    getManager,
    getView: () => manager?.view,
    consumeResults: (ids) => resultDelivery.consume(ids),
    forget(ids) {
      resultDelivery.consume(ids);
      for (const id of ids) {
        persistedSignatures.delete(id);
        pi.appendEntry(SUBAGENT_STATE_ENTRY, { version: 1, id, removed: true } satisfies PersistedRemoval);
      }
    },
    flushResults,
    async start(ctx) {
      sessionContext = ctx;
      sessionId = ctx.sessionManager.getSessionId();
      costKey = `subagents:${sessionId}`;
      if (ctx.hasUI) ui = ctx.ui;
      const saved = savedSessions.get(sessionId);
      if (saved) {
        savedSessions.delete(sessionId);
        manager = saved.manager;
        resultDelivery = saved.resultDelivery;
        persistedSignatures = saved.persistedSignatures;
        if (manager) connectManager(manager);
        return;
      }
      const disposedLegacy = await disposeLegacySavedSessions(sessionId);
      const { records, highestId } = restorableSubagents(ctx.sessionManager.getBranch());
      if (highestId === 0) return;
      const restoring = getManager();
      restoring.reserveIds(highestId);
      // Disposing a legacy saved session in this process released its ownership, so do not reset on our own PID.
      if (hasLiveSubagentOwner(records.values(), disposedLegacy ? process.pid : undefined)) {
        pi.appendEntry(SUBAGENT_STATE_ENTRY, { version: 1, reset: true } satisfies PersistedReset);
        return;
      }
      const tracked = [...records.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-MAX_TRACKED);
      for (const record of tracked) {
        if (sessionContext !== ctx) return;
        await restoring.restore([record], {
          parentCwd: ctx.cwd,
          projectTrusted: resolveStandaloneChildProjectTrust({
            parentCwd: ctx.cwd,
            childCwd: record.cwd,
            parentTrusted: ctx.isProjectTrusted(),
          }),
          ...(ctx.model ? { inheritedModel: { provider: ctx.model.provider, id: ctx.model.id } } : {}),
          inheritedThinkingLevel: pi.getThinkingLevel(),
          modelRegistry: ctx.modelRegistry,
        });
        if (sessionContext !== ctx) return;
        if (record.status === "running" && restoring.view.get(record.id))
          await restoring.send(record.id, RECONNECT_PROMPT).catch(() => {});
      }
    },
    async shutdown(preserve) {
      sessionContext = undefined;
      ui = undefined;
      manager?.view.setOnSettled(undefined);
      manager?.view.setOnQuestion(undefined);
      unsubStatus?.();
      unsubStatus = undefined;
      registerTransientSegment(pi.events, "subagents", null);
      if (preserve && sessionId) {
        savedSessions.set(sessionId, { manager, resultDelivery, persistedSignatures });
      } else {
        resultDelivery.clear();
        if (costKey) registerBackgroundCost(pi.events, costKey, null);
        await manager?.dispose();
        for (const [savedId, saved] of savedSessions) {
          saved.resultDelivery.clear();
          registerBackgroundCost(pi.events, `subagents:${savedId}`, null);
          await saved.manager?.dispose();
        }
        savedSessions.clear();
        await disposeLegacySavedSessions();
      }
      sessionId = undefined;
      costKey = undefined;
      manager = undefined;
      resultDelivery = createDeferredResultDelivery<SubagentSnapshot>();
      persistedSignatures = new Map();
    },
  };
}

function registerSubagentLifecycle(pi: ExtensionAPI, background: BackgroundHub, controller: SubagentController) {
  let unregisterProvider: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    // Restoring saved subagents can create and bind several child sessions.
    // Register the provider immediately and restore them after input is live.
    controller.start(ctx).catch(() => {});
    unregisterProvider?.();
    unregisterProvider = background.registerProvider("subagents", {
      label: "Subagents",
      list() {
        return (controller.getView()?.list() ?? []).map((snap) => ({
          id: snap.id,
          title: snap.title,
          status: snap.status,
          elapsed: () => formatElapsed(snap),
          meta: () => {
            const parts: string[] = [];
            if (snap.meta.modelLabel) parts.push(snap.meta.modelLabel);
            const util = formatContextUtilization(snap.usage);
            if (util) parts.push(util);
            return parts;
          },
        }));
      },
      subscribe(cb) {
        return controller.getView()?.subscribe(cb) ?? (() => {});
      },
      async openDetail(id, viewContext) {
        const manager = controller.getManager();
        const opened = await manager.open(id).catch((error: Error) => {
          viewContext.ui.notify(error.message, "error");
          return true;
        });
        if (opened) return "close";
        await openTakeoverView(id, viewContext, manager.view);
      },
      kill(id) {
        controller.getView()?.requestAbort(id);
      },
    });
  });
  pi.on("agent_settled", () => controller.flushResults());
  pi.on("session_shutdown", async (event) => {
    unregisterProvider?.();
    unregisterProvider = undefined;
    await controller.shutdown(
      event.reason === "reload" || event.reason === "new" || event.reason === "resume" || event.reason === "fork",
    );
  });
}

/** OpenCode models can bill per token, so the user must approve each one before a subagent runs on it. */
const isOpencodeProvider = (provider: string) => provider === "opencode-go" || provider === "opencode";

function registerSpawnTool(pi: ExtensionAPI, controller: SubagentController) {
  const approvedModels = new Set<string>();
  pi.on("session_start", (_event, ctx) => {
    approvedModels.clear();
    const modelOptions: ScopedModelOption[] = [
      ...new Map(
        ctx.scopedModels
          .filter(({ model }) => !isOpencodeProvider(model.provider))
          .map(({ model }) => {
            const id = `${model.provider}/${model.id}`;
            return [id, { id, inputCost: model.cost.input, outputCost: model.cost.output }] as const;
          }),
      ).values(),
    ]
      .toSorted((a, b) => a.inputCost + a.outputCost - (b.inputCost + b.outputCost) || a.id.localeCompare(b.id))
      .slice(0, 12);
    pi.registerTool({
      name: "subagent_spawn",
      label: "Spawn Subagent",
      description: buildSubagentSpawnToolDescription(modelOptions, terminalBackendAvailable()),
      promptSnippet: SUBAGENT_SPAWN_PROMPT_SNIPPET,
      promptGuidelines: SUBAGENT_SPAWN_PROMPT_GUIDELINES,
      parameters: Type.Object({
        prompt: Type.String({
          description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.prompt,
        }),
        name: Type.String({
          description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.name,
        }),
        working_dir: Type.Optional(
          Type.String({
            description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.workingDir,
          }),
        ),
        model: Type.String({
          description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.model,
        }),
        reasoning_effort: Type.Unsafe<ReasoningEffort>({
          type: "string",
          enum: [...REASONING_EFFORTS],
          description: SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS.reasoningEffort,
        }),
      }),
      renderCall(args, theme) {
        return toolCall(theme, "subagent_spawn", {
          primary: args.name,
          details: [args.model, args.reasoning_effort, args.working_dir && `cwd ${args.working_dir}`],
          body: args.prompt,
        });
      },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const manager = controller.getManager();
        const cwd = path.resolve(ctx.cwd, params.working_dir ?? ".");
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())
          throw new Error(`working_dir is not a directory: ${cwd}`);
        const model = params.model.trim();
        if (!model) throw new Error("model is required.");
        const resolved = resolveChildModel(ctx.modelRegistry, model, ctx.model);
        const resolvedId = resolved && `${resolved.provider}/${resolved.id}`;
        if (resolved && resolvedId && isOpencodeProvider(resolved.provider) && !approvedModels.has(resolvedId)) {
          const approved =
            ctx.hasUI &&
            (await ctx.ui.confirm(
              "Allow paid subagent model?",
              `${resolvedId} may cost money. Allow it for this session?`,
            ));
          if (!approved)
            throw new Error(
              `${resolvedId} is not allowed for subagents without user approval. Use a non-OpenCode model, or ask the user to approve it.`,
            );
          approvedModels.add(resolvedId);
        }
        const title = params.name.trim().slice(0, 160) || "subagent";
        const snap = await manager.spawn({
          prompt: params.prompt,
          title,
          cwd,
          model,
          reasoningEffort: params.reasoning_effort,
          parent: {
            parentCwd: ctx.cwd,
            projectTrusted: resolveStandaloneChildProjectTrust({
              parentCwd: ctx.cwd,
              childCwd: cwd,
              parentTrusted: ctx.isProjectTrusted(),
            }),
            ...(ctx.model
              ? {
                  inheritedModel: {
                    provider: ctx.model.provider,
                    id: ctx.model.id,
                  },
                }
              : {}),
            inheritedThinkingLevel: pi.getThinkingLevel(),
            modelRegistry: ctx.modelRegistry,
          },
        });
        return {
          content: [
            {
              type: "text",
              text: buildSubagentSpawnResult({
                id: snap.id,
                title: snap.title,
                modelLabel: snap.meta.modelLabel ?? "?",
                cwd,
              }),
            },
          ],
          details: {
            id: snap.id,
            title: snap.title,
            cwd,
            model: snap.meta.modelLabel,
          },
        };
      },
    });
  });
}

function waitResult(manager: SubagentManager, ids: string[]) {
  const sections: string[] = [];
  let remainingBytes = WAIT_OUTPUT_MAX_BYTES;
  for (const id of ids) {
    const snap = manager.view.get(id);
    if (!snap) {
      sections.push(`## ${id}\n\n(no longer tracked)`);
      continue;
    }
    const question = snap.pendingQuestions[0];
    const verb = question
      ? "is waiting for an answer"
      : snap.status === "error"
        ? "failed"
        : snap.status === "running"
          ? "is still running"
          : snap.status === "paused"
            ? "is paused"
            : "finished";
    let section = `## ${snap.id} "${snap.title}" ${verb}`;
    if (snap.errorText) section += `\nError: ${snap.errorText}`;
    const outputBudget = Math.max(
      512,
      Math.min(WAIT_PER_AGENT_MAX_BYTES, remainingBytes - Buffer.byteLength(section, "utf8") - 2),
    );
    section += question
      ? `\n\nQuestion: ${question.text}\n\nReply with subagent_message({ id: "${snap.id}", message: "..." }).`
      : `\n\n${truncatedOutput(snap, outputBudget)}`;
    const sectionBytes = Buffer.byteLength(section, "utf8");
    if (sectionBytes > remainingBytes) {
      sections.push(`## ${snap.id} "${snap.title}"\n\n[omitted: total wait output limit reached]`);
      break;
    }
    sections.push(section);
    remainingBytes -= sectionBytes;
  }
  const bounded = truncateHead(sections.join(TASK_SECTION_SEPARATOR), {
    maxBytes: WAIT_OUTPUT_MAX_BYTES - 128,
    maxLines: DEFAULT_MAX_LINES,
  });
  return bounded.truncated
    ? `${bounded.content}\n\n[wait output truncated at the total output limit]`
    : bounded.content;
}

function registerMessageTool(pi: ExtensionAPI, controller: SubagentController) {
  pi.registerTool({
    name: "subagent_message",
    label: "Message Subagent",
    description: SUBAGENT_MESSAGE_TOOL_DESCRIPTION,
    parameters: Type.Object({
      id: Type.String({
        description: SUBAGENT_MESSAGE_PARAMETER_DESCRIPTIONS.id,
      }),
      message: Type.String({
        description: SUBAGENT_MESSAGE_PARAMETER_DESCRIPTIONS.message,
      }),
    }),
    renderCall(args, theme) {
      return toolCall(theme, "subagent_message", { primary: args.id, body: args.message });
    },
    async execute(_toolCallId, params) {
      const manager = controller.getManager();
      const message = params.message.trim();
      if (!message) throw new Error("Provide a non-empty message.");
      requireKnownIds(manager, [params.id]);
      const result = await manager.message(params.id, message);
      const text =
        result.kind === "answered" ? `Answered ${params.id}: ${result.question.text}` : `Sent message to ${params.id}.`;
      return {
        content: [{ type: "text", text }],
        details: { id: params.id, action: result.kind, message },
      };
    },
  });
}

/** The subagent side of `wait` and `background_tasks`. */
function registerSubagentTasks(tasks: BackgroundTasks, controller: SubagentController) {
  const kind: TaskKind = {
    name: "subagent",
    has: (id) => controller.getView()?.get(id) !== undefined,
    list: () => (controller.getView()?.list() ?? []).map(describeSubagentProgress),
    async cancel(ids) {
      const manager = controller.getManager();
      const report = await manager.cancel(requireKnownIds(manager, ids));
      return report.map((entry) =>
        entry.cancelled
          ? `Cancelled ${entry.id} "${entry.title}".`
          : `${entry.id} "${entry.title}" was already ${entry.status}.`,
      );
    },
    async settle(ids, signal, onProgress) {
      const manager = controller.getManager();
      const known = requireKnownIds(manager, ids);
      await manager.waitFor(known, (pending) => onProgress?.(`Waiting for ${pending.join(", ")}...`), signal);
      controller.consumeResults(known);
      return waitResult(manager, known);
    },
    snapshot(ids) {
      const manager = controller.getManager();
      const known = requireKnownIds(manager, ids);
      const pending = known.filter((id) => {
        const snap = manager.view.get(id);
        return (snap?.status === "running" || snap?.status === "paused") && snap.pendingQuestions.length === 0;
      });
      const settled = known.filter((id) => !pending.includes(id));
      controller.consumeResults(settled);
      return Promise.resolve({ text: settled.length > 0 ? waitResult(manager, settled) : "", pending });
    },
    async compact(ids, instructions, signal) {
      const manager = controller.getManager();
      const known = requireKnownIds(manager, ids);
      const abortMessage = "Compaction wait aborted. Subagents may still finish compacting.";
      if (signal?.aborted) throw new Error(abortMessage);
      // Aborting stops only this wait; each subagent stays compacting until its compaction finishes.
      const compacting = manager.compact(known, instructions);
      const report = await (signal ? untilAborted(compacting, signal, abortMessage) : compacting);
      return batchText(
        report,
        report.map((entry) =>
          entry.errorText !== undefined
            ? `Did not compact ${entry.id} "${entry.title}": ${entry.errorText}`
            : `Compacted ${entry.id} "${entry.title}": ${formatCompactTokens(entry.tokensBefore ?? 0)} tokens` +
              (entry.estimatedTokensAfter === undefined
                ? "."
                : ` -> about ${formatCompactTokens(entry.estimatedTokensAfter)}.`),
        ),
      );
    },
    async remove(ids) {
      const manager = controller.getManager();
      const report = await manager.remove(requireKnownIds(manager, ids));
      controller.forget(report.filter((entry) => entry.errorText === undefined).map((entry) => entry.id));
      return batchText(
        report,
        report.map((entry) =>
          entry.errorText === undefined
            ? `Removed ${entry.id} "${entry.title}".`
            : `Did not remove ${entry.id} "${entry.title}": ${entry.errorText}`,
        ),
      );
    },
  };
  tasks.register("subagents", kind);
}

type SubagentMessageDetails = {
  id?: string;
  title?: string;
  status?: string;
};

const PREVIEW_RENDER_WIDTH = 1000;

function registerSubagentMessageRenderers(pi: ExtensionAPI) {
  // Click toggles, keyed by message and dropped when Ctrl+O changes the global state, like tool rows.
  const toggles = new WeakMap<object, { globalExpanded: boolean; expanded: boolean }>();

  const renderer =
    (kind: "question" | "result"): MessageRenderer =>
    (message, options, theme) => {
      const details = (message.details ?? {}) as SubagentMessageDetails;
      const failed = details.status === "error";
      const [icon, status] =
        kind === "question"
          ? [theme.fg("warning", "?"), "needs an answer"]
          : failed
            ? [theme.fg("error", "✗"), "failed"]
            : [theme.fg("success", "■"), "finished"];
      const header =
        `${icon} ` +
        theme.fg("accent", theme.bold(`subagent ${details.id ?? "?"}`)) +
        theme.fg("muted", ` · ${details.title ?? ""} · ${status}`);
      const body = (isString(message.content) ? message.content : "").split("\n").slice(1).join("\n").trim();
      const markdown = new Markdown(body, 0, 0, getMarkdownTheme());
      const background = (text: string) =>
        theme.bg(kind === "question" ? "toolPendingBg" : failed ? "toolErrorBg" : "toolSuccessBg", text);

      const toggle = toggles.get(message);
      if (toggle && toggle.globalExpanded !== options.expanded) toggles.delete(message);
      const isExpanded = () => toggles.get(message)?.expanded ?? options.expanded;

      const collapsed = new Box(options.outputPad, 0, background);
      collapsed.addChild({
        render: (width) => {
          const preview = markdown
            .render(PREVIEW_RENDER_WIDTH)
            .map((line) => line.trim())
            .find((line) => line.length > 0);
          return [truncateToWidth(preview ? `${header}${theme.fg("muted", " · ")}${preview}` : header, width)];
        },
        invalidate: () => markdown.invalidate(),
      });
      const expanded = new Box(options.outputPad, 1, background);
      expanded.addChild(new Text(header, 0, 0));
      expanded.addChild(new Spacer(1));
      expanded.addChild(markdown);

      const view = {
        render: (width: number) => (isExpanded() ? expanded : collapsed).render(width),
        invalidate: () => {
          collapsed.invalidate();
          expanded.invalidate();
        },
      };
      const region = new MouseRegion(view, (event) => {
        if (event.type !== "click" || event.button !== "left") return undefined;
        toggles.set(message, { globalExpanded: options.expanded, expanded: !isExpanded() });
        return { handled: true };
      });
      return Object.assign(region, { [COMPACT_ROW]: () => !isExpanded() });
    };

  pi.registerMessageRenderer("subagent-question", renderer("question"));
  pi.registerMessageRenderer("subagent-result", renderer("result"));
}

export function setupSubagents(pi: ExtensionAPI, background: BackgroundHub, tasks: BackgroundTasks) {
  const controller = createSubagentController(pi);
  registerSpawnTool(pi, controller);
  registerSubagentLifecycle(pi, background, controller);
  registerMessageTool(pi, controller);
  registerSubagentTasks(tasks, controller);
  registerSubagentMessageRenderers(pi);
}
