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
import { isString } from "./shared/guards.ts";
import { toolCall } from "./shared/tool-call.ts";

export const TOOL_NAME = "compact_context";
export const MIN_CONTEXT_TOKENS = 100_000;
/** After MIN_CONTEXT_TOKENS, tool results report context size again each time it grows by this much. */
export const CONTEXT_NOTICE_STEP = 50_000;

export const RESUME_MESSAGE =
  'You compacted your context with compact_context; the summary above replaces the earlier conversation. To recover exact details from before the compaction, use session_search, then session_read with session: "current" and from=<entry>.';

/** Largest handoff the tool accepts, about 10k tokens. */
export const MAX_HANDOFF_CHARS = 40_000;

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
 * `keepRecentTokens` (at most half of all entries, so short contexts still keep a tail) after it,
 * so tool results stay with their calls. 0 keeps nothing.
 * A simplified version of Pi's private `findProjectedCutPoint`.
 */
export function findCutIndex(entries: ContextEntry[], keepRecentTokens: number) {
  const entryTokens = entries.map((entry) => entry.messages.reduce((sum, message) => sum + estimateTokens(message), 0));
  const budget = Math.min(keepRecentTokens, entryTokens.reduce((sum, tokens) => sum + tokens, 0) / 2);
  let budgetIndex = entries.length;
  let tailTokens = 0;
  while (budgetIndex > 0 && tailTokens < budget) {
    budgetIndex--;
    tailTokens += entryTokens[budgetIndex]!;
  }
  if (budgetIndex === 0) return 0;
  const cutIndex = entries.findIndex((entry, index) => index >= budgetIndex && isCutPoint(entry));
  return cutIndex === -1 ? 0 : cutIndex;
}

type Timing = "now" | "after_reply";
type Mode = "summarize" | "handoff";
type Request = { mode: Mode; text: string | undefined; timing: Timing };

/** The text of the most recent user message still in context, if any. */
export function lastUserText(entries: ContextEntry[]): string | undefined {
  const texts = entries
    .flatMap((entry) => entry.messages)
    .flatMap((message) => {
      if (message.role !== "user") return [];
      if (isString(message.content)) return [message.content];
      return [message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n")];
    });
  return texts.findLast((value) => value.trim() !== "");
}

const validateHandoff = (handoff: string | undefined) => {
  if (!handoff?.trim()) return 'mode "handoff" needs the continuation prompt in text.';
  if (handoff.length > MAX_HANDOFF_CHARS)
    return `text is ${handoff.length.toLocaleString("en-US")} characters; the limit is ${MAX_HANDOFF_CHARS.toLocaleString("en-US")}. Shorten it.`;
};

const handoffResumeMessage = (userText: string | undefined) =>
  [
    'You compacted your context with compact_context; the handoff above replaces the earlier conversation. To recover exact details from before the compaction, use session_search, then session_read with session: "current" and from=<entry>.',
    ...(userText === undefined
      ? []
      : [`The most recent user message, verbatim:\n<user_message>\n${userText}\n</user_message>`]),
  ].join("\n\n");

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

    const summarized = async (event: BoundaryState, instructions: string | undefined, ctx: ExtensionContext) => {
      const entries = event.context.contextEntries;
      const cutIndex = findCutIndex(entries, DEFAULT_COMPACTION_SETTINGS.keepRecentTokens);
      const summary = await summarize(pi)(
        (cutIndex === 0 ? entries : entries.slice(0, cutIndex)).flatMap((entry) => entry.messages),
        instructions,
        ctx,
      );
      return [
        {
          type: "compaction" as const,
          summary: summary.text,
          firstKeptEntryId: cutIndex === 0 ? null : (entries[cutIndex]?.sourceEntry.id ?? null),
          usage: summary.usage,
        },
        { type: "custom_message" as const, customType: "self-compact", content: RESUME_MESSAGE, display: false },
      ];
    };

    /** The model's own text replaces the older conversation; the recent tail stays for scrollback. */
    const handedOff = (event: BoundaryState, handoff: string) => {
      const entries = event.context.contextEntries;
      const cutIndex = findCutIndex(entries, DEFAULT_COMPACTION_SETTINGS.keepRecentTokens);
      const keptUserText = cutIndex === 0 ? undefined : lastUserText(entries.slice(cutIndex));
      return [
        {
          type: "compaction" as const,
          summary: handoff,
          firstKeptEntryId: cutIndex === 0 ? null : (entries[cutIndex]?.sourceEntry.id ?? null),
        },
        {
          type: "custom_message" as const,
          customType: "self-compact",
          content: handoffResumeMessage(keptUserText === undefined ? lastUserText(entries) : undefined),
          display: false,
        },
      ];
    };

    const compact = async (event: BoundaryState, request: Request, ctx: ExtensionContext): Promise<BoundaryResult> => {
      ctx.ui.setWorkingMessage("Compacting context...");
      try {
        return {
          entries: [
            ...event.entries,
            ...(request.mode === "handoff" && request.text !== undefined
              ? handedOff(event, request.text)
              : await summarized(event, request.text, ctx)),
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
      description: `Replace your conversation history so later turns run on a smaller context. Mode "handoff" replaces it with the text you write (no summarizer runs). Mode "summarize" has a summarizer write it and keeps roughly the last ${DEFAULT_COMPACTION_SETTINGS.keepRecentTokens.toLocaleString("en-US")} tokens verbatim; it is refused below ${MIN_CONTEXT_TOKENS.toLocaleString("en-US")} context tokens, because a smaller context costs more to summarize than it saves. Tool results report your context size once it passes that.`,
      promptSnippet: "Compact your own context at a natural stopping point",
      promptGuidelines: [
        "Use compact_context when you finish a phase of work and the next phase needs little of the earlier detail, especially right before a long wait on CI, deployments, or subagents. Do not use it in the middle of a task whose exact earlier output you still need.",
        `Prefer compact_context mode "handoff" when you know what the next phase needs: write the full continuation prompt in text (goal, state, next steps, IDs, paths, branch names, open questions). Older history is dropped; only roughly the last ${DEFAULT_COMPACTION_SETTINGS.keepRecentTokens.toLocaleString("en-US")} tokens stay verbatim, so include in text what you still need. Use mode "summarize" only when you cannot say what matters; text then optionally steers the summary. Never ask the summarizer to keep text verbatim; use "handoff" for that.`,
        'Use compact_context timing "now" before work that continues in this run, such as a blocking wait. Use "after_reply" when you are about to end your reply, such as before a non-blocking wait.',
      ],
      parameters: Type.Object({
        mode: Type.Union([Type.Literal("summarize"), Type.Literal("handoff")], {
          description:
            '"handoff" replaces the conversation with exactly the text you provide. "summarize" has a summarizer condense it and is refused below the minimum context size.',
        }),
        text: Type.Optional(
          Type.String({
            description: `In "handoff" mode (required): the full continuation prompt, at most ${MAX_HANDOFF_CHARS.toLocaleString("en-US")} characters. In "summarize" mode: what the summary should focus on.`,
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
        return toolCall(theme, TOOL_NAME, { details: [args.mode, args.timing], body: args.text });
      },
      execute(toolCallId, params, _signal, _onUpdate, ctx) {
        const { mode } = params;
        const handoffError = mode === "handoff" ? validateHandoff(params.text) : undefined;
        if (handoffError) return Promise.reject(new Error(`Not compacted: ${handoffError}`));
        const tokens = ctx.getContextUsage()?.tokens ?? null;
        if (mode === "summarize" && (tokens === null || tokens < MIN_CONTEXT_TOKENS)) {
          const size = tokens === null ? "unknown" : `${tokens.toLocaleString("en-US")} tokens`;
          return Promise.reject(
            new Error(
              `Not compacted: context is ${size}; compact_context needs at least ${MIN_CONTEXT_TOKENS.toLocaleString("en-US")}. Continue without compacting.`,
            ),
          );
        }
        const timing = params.timing ?? "now";
        pending.set(toolCallId, { mode, text: params.text?.trim() || undefined, timing });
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
      return compact(event, request, ctx);
    });

    pi.on("agent_before_settle", async (event, ctx) => {
      const request = afterReply;
      afterReply = undefined;
      if (request === undefined || event.outcome !== "completed") return;
      return compact(event, request, ctx);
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
