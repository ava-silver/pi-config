/**
 * `compact_context` tool: lets the model compact its own context at a natural stopping point.
 *
 * The tool only records the request. A later boundary summarizes the projected context before the
 * most recent ~20k tokens and appends a compaction that keeps that tail: `turn_end` for timing
 * "now", so the run continues on the compacted context instead of aborting and settling like
 * `ctx.compact()` would, or `agent_before_settle` for "after_reply".
 */
import type { Usage } from "@earendil-works/pi-ai";
import type {
  BoundaryResult,
  BoundaryState,
  ExtensionAPI,
  ExtensionContext,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { DEFAULT_COMPACTION_SETTINGS, estimateTokens, generateSummaryWithUsage } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { toolCall } from "./shared/tool-call.ts";

export const TOOL_NAME = "compact_context";
export const MIN_CONTEXT_TOKENS = 100_000;
/** After MIN_CONTEXT_TOKENS, tool results report context size again each time it grows by this much. */
export const CONTEXT_NOTICE_STEP = 50_000;

export const RESUME_MESSAGE =
  'You compacted your context with compact_context; the summary above replaces the earlier conversation. To recover exact details from before the compaction, use session_search, then session_read with session: "current" and from=<entry>.';

export type Summarize = (
  messages: TurnEndEvent["context"]["contextMessages"],
  instructions: string | undefined,
  ctx: ExtensionContext,
) => Promise<{ text: string; usage: Usage }>;

const text = (value: string) => [{ type: "text" as const, text: value }];

type ContextEntry = TurnEndEvent["context"]["contextEntries"][number];

const CUT_ROLES = new Set(["user", "assistant", "bashExecution", "custom"]);
const isCutPoint = (entry: ContextEntry) =>
  entry.sourceEntry.type !== "compaction" && entry.messages.some((message) => CUT_ROLES.has(message.role));

/**
 * Index of the first entry to keep: the earliest cut point that still leaves at least
 * `keepRecentTokens` after it, so tool results stay with their calls. 0 keeps nothing.
 * A simplified version of Pi's private `findProjectedCutPoint`.
 */
export function findCutIndex(entries: ContextEntry[], keepRecentTokens: number) {
  let budgetIndex = entries.length;
  let tailTokens = 0;
  while (budgetIndex > 0 && tailTokens < keepRecentTokens) {
    budgetIndex--;
    tailTokens += entries[budgetIndex]!.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  }
  if (budgetIndex === 0) return 0;
  const cutIndex = entries.findIndex((entry, index) => index >= budgetIndex && isCutPoint(entry));
  return cutIndex === -1 ? 0 : cutIndex;
}

type Timing = "now" | "after_reply";
type Request = { instructions: string | undefined; timing: Timing };

const ACCEPTED = {
  now: "Context compacts before your next response.",
  after_reply: "Context compacts after your final reply in this run.",
} satisfies Record<Timing, string>;

export function createSelfCompact(summarize: (pi: ExtensionAPI) => Summarize) {
  return (pi: ExtensionAPI) => {
    const pending = new Map<string, Request>();
    let afterReply: Request | undefined;
    // The model can't see its context size, so tell it when compact_context becomes available and as it grows.
    let noticedStep = -1;

    const compact = async (
      event: BoundaryState,
      instructions: string | undefined,
      ctx: ExtensionContext,
    ): Promise<BoundaryResult> => {
      ctx.ui.setWorkingMessage("Compacting context...");
      try {
        const entries = event.context.contextEntries;
        const cutIndex = findCutIndex(entries, DEFAULT_COMPACTION_SETTINGS.keepRecentTokens);
        const summarized = cutIndex === 0 ? entries : entries.slice(0, cutIndex);
        const summary = await summarize(pi)(
          summarized.flatMap((entry) => entry.messages),
          instructions,
          ctx,
        );
        return {
          entries: [
            ...event.entries,
            {
              type: "compaction",
              summary: summary.text,
              firstKeptEntryId: cutIndex === 0 ? null : (entries[cutIndex]?.sourceEntry.id ?? null),
              usage: summary.usage,
            },
            { type: "custom_message", customType: "self-compact", content: RESUME_MESSAGE, display: false },
          ],
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          entries: [
            ...event.entries,
            {
              type: "custom_message",
              customType: "self-compact",
              content: `compact_context failed: ${reason}. Your context was not compacted.`,
              display: false,
            },
          ],
        };
      } finally {
        ctx.ui.setWorkingMessage();
      }
    };

    pi.registerTool({
      name: TOOL_NAME,
      label: "Compact context",
      description: `Replace your conversation history with a summary so later turns run on a smaller context. It keeps roughly the last ${DEFAULT_COMPACTION_SETTINGS.keepRecentTokens.toLocaleString("en-US")} tokens verbatim. It is refused below ${MIN_CONTEXT_TOKENS.toLocaleString("en-US")} context tokens; tool results report your context size once it passes that. Each call costs one summarization request.`,
      promptSnippet: "Compact your own context at a natural stopping point",
      promptGuidelines: [
        "Use compact_context when you finish a phase of work and the next phase needs little of the earlier detail, especially right before a long wait on CI, deployments, or subagents. Do not use it in the middle of a task whose exact earlier output you still need.",
        "When calling compact_context, list in instructions what the next phase needs verbatim: the goal, next steps, IDs, paths, branch names, and open questions.",
        'Use compact_context timing "now" before work that continues in this run, such as a blocking wait. Use "after_reply" when you are about to end your reply, such as before a non-blocking wait.',
      ],
      parameters: Type.Object({
        instructions: Type.Optional(
          Type.String({
            description: "What the summary must keep, such as the goal, next steps, IDs, paths, and open questions.",
          }),
        ),
        timing: Type.Optional(
          Type.Union([Type.Literal("now"), Type.Literal("after_reply")], {
            description:
              '"now" (default) compacts after this tool batch, before your next response. "after_reply" compacts after your final reply in this run, so the next prompt or wake-up starts compacted.',
          }),
        ),
      }),
      renderCall(args, theme) {
        return toolCall(theme, TOOL_NAME, { details: [args.timing], body: args.instructions });
      },
      execute(toolCallId, params, _signal, _onUpdate, ctx) {
        const tokens = ctx.getContextUsage()?.tokens ?? null;
        if (tokens === null || tokens < MIN_CONTEXT_TOKENS) {
          const size = tokens === null ? "unknown" : `${tokens.toLocaleString("en-US")} tokens`;
          return Promise.reject(
            new Error(
              `Not compacted: context is ${size}; compact_context needs at least ${MIN_CONTEXT_TOKENS.toLocaleString("en-US")}. Continue without compacting.`,
            ),
          );
        }
        const timing = params.timing ?? "now";
        pending.set(toolCallId, { instructions: params.instructions, timing });
        return Promise.resolve({ content: text(ACCEPTED[timing]), details: undefined });
      },
    });

    pi.on("tool_result", (event, ctx) => {
      const usage = ctx.getContextUsage();
      if (usage?.tokens == null) return;
      const step =
        usage.tokens < MIN_CONTEXT_TOKENS ? -1 : Math.floor((usage.tokens - MIN_CONTEXT_TOKENS) / CONTEXT_NOTICE_STEP);
      const notify = step > noticedStep;
      noticedStep = step;
      if (!notify) return;
      const notice = `Context: ${usage.tokens.toLocaleString("en-US")} of ${usage.contextWindow.toLocaleString("en-US")} tokens.`;
      return {
        content: [...event.content, ...text(notice)],
        ...(event.structuredContent !== undefined && { structuredContent: event.structuredContent }),
      };
    });

    pi.on("turn_end", async (event, ctx) => {
      const request = event.toolResults.map((result) => pending.get(result.toolCallId)).find(Boolean);
      if (request === undefined) return;
      pending.clear();
      if (event.outcome !== "completed") return;
      if (request.timing === "after_reply") {
        afterReply = request;
        return;
      }
      return compact(event, request.instructions, ctx);
    });

    pi.on("agent_before_settle", async (event, ctx) => {
      const request = afterReply;
      afterReply = undefined;
      if (request === undefined || event.outcome !== "completed") return;
      return compact(event, request.instructions, ctx);
    });

    // An aborted run skips agent_before_settle.
    pi.on("agent_settled", () => {
      afterReply = undefined;
    });
  };
}

/** Summarize with the session model, using Pi's default compaction prompt. */
const summarizeWithSessionModel =
  (pi: ExtensionAPI): Summarize =>
  async (messages, instructions, ctx) => {
    const model = ctx.model && ctx.modelRegistry.find(ctx.model.provider, ctx.model.id);
    if (!model) throw new Error("no model selected");
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok) throw new Error(auth.error);
    return generateSummaryWithUsage(
      messages,
      auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model,
      undefined,
      auth.apiKey,
      // Drop null (deleted) headers, as Pi's own compaction does.
      auth.headers &&
        Object.fromEntries(
          Object.entries(auth.headers).filter((entry): entry is [string, string] => entry[1] !== null),
        ),
      ctx.signal,
      instructions,
      undefined,
      pi.getThinkingLevel(),
      undefined,
      auth.env,
    );
  };

export default createSelfCompact(summarizeWithSessionModel);
