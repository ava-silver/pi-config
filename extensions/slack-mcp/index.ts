import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { authenticate } from "./auth.ts";
import { callSlackTool, resolveChannel, SlackAuthRequiredError } from "./client.ts";
import { toolCall } from "../shared/tool-call.ts";

const AUTH_REQUIRED_MESSAGE = "This opens Slack in your browser. Approve the connection to let Pi use Slack.";
const SEARCH_LIMIT = 20;
const READ_CHANNEL_LIMIT = 50;
const READ_THREAD_LIMIT = 100;

const SearchParams = Type.Object({
  query: Type.String({
    description: "Slack search query. Supports filters such as in:#channel, from:name, and after:YYYY-MM-DD.",
  }),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: SEARCH_LIMIT, description: `Results to return, up to ${SEARCH_LIMIT}.` }),
  ),
});

const ReadParams = Type.Object({
  channel: Type.Optional(
    Type.String({
      description: "A Slack channel name, such as #team-platform, or a channel ID. Required unless file_id is set.",
    }),
  ),
  message_ts: Type.Optional(
    Type.String({ description: "Parent message timestamp. Reads that thread instead of the channel." }),
  ),
  file_id: Type.Optional(Type.String({ description: "File ID from a Slack result. Reads that file." })),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: READ_THREAD_LIMIT,
      description: `Messages to return: up to ${READ_CHANNEL_LIMIT} for a channel or ${READ_THREAD_LIMIT} for a thread.`,
    }),
  ),
});

const CreateDraftParams = Type.Object({
  channel: Type.String({ description: "A Slack channel name or ID." }),
  message: Type.String({ description: "Draft message in standard Markdown, with links as [text](url)." }),
  thread_ts: Type.Optional(Type.String({ description: "Parent message timestamp for a thread reply draft." })),
});

async function connectSlack(ctx: ExtensionContext, signal?: AbortSignal): Promise<{ team: string } | undefined> {
  if (!ctx.hasUI) throw new Error("Slack authentication requires Pi's interactive UI. Run /slack-auth in Pi.");

  const approved = await ctx.ui.confirm(
    "Connect Slack?",
    AUTH_REQUIRED_MESSAGE,
    signal === undefined ? {} : { signal },
  );
  if (!approved) return undefined;

  ctx.ui.notify("Opening Slack authorization in your browser…", "info");
  const result = await authenticate({
    ...(signal === undefined ? {} : { signal }),
    onAuthorizationUrl: (url) => ctx.ui.notify(`If no browser opened, open: ${url}`, "info"),
  });
  ctx.ui.notify(`Connected to ${result.team}.`, "info");
  return result;
}

async function withAuth(
  ctx: ExtensionContext,
  signal: AbortSignal | undefined,
  run: () => Promise<string>,
): Promise<string> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof SlackAuthRequiredError)) throw error;
    if (!(await connectSlack(ctx, signal))) throw error;
    return run();
  }
}

async function read(
  params: { channel?: string; message_ts?: string; file_id?: string; limit?: number },
  signal?: AbortSignal,
): Promise<string> {
  if (params.file_id) return callSlackTool("slack_read_file", { file_id: params.file_id }, signal);
  if (!params.channel) throw new Error("Set channel, or set file_id to read a file.");

  const channelId = await resolveChannel(params.channel, signal);
  return params.message_ts
    ? callSlackTool(
        "slack_read_thread",
        { channel_id: channelId, message_ts: params.message_ts, limit: params.limit ?? READ_THREAD_LIMIT },
        signal,
      )
    : callSlackTool(
        "slack_read_channel",
        { channel_id: channelId, limit: Math.min(params.limit ?? READ_CHANNEL_LIMIT, READ_CHANNEL_LIMIT) },
        signal,
      );
}

function text(content: string) {
  return { content: [{ type: "text" as const, text: content }], details: {} };
}

export default function slackExtension(pi: ExtensionAPI): void {
  pi.registerCommand("slack-auth", {
    description: "Connect or reconnect Slack",
    handler: async (_args, ctx) => {
      await connectSlack(ctx);
    },
  });

  pi.registerTool({
    name: "slack_search",
    label: "Search Slack",
    description: `Search messages and files across every Slack conversation the user can access. Returns at most ${SEARCH_LIMIT} results.`,
    parameters: SearchParams,
    renderCall(args, theme) {
      return toolCall(theme, "slack_search", { details: [args.limit && `limit ${args.limit}`], body: args.query });
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return text(
        await withAuth(ctx, signal, () =>
          callSlackTool(
            "slack_search_public_and_private",
            { query: params.query, limit: params.limit ?? SEARCH_LIMIT },
            signal,
          ),
        ),
      );
    },
  });

  pi.registerTool({
    name: "slack_read",
    label: "Read Slack",
    description:
      "Read recent channel messages, a thread (with message_ts), or a file (with file_id). File output is truncated to 50 KB or 2,000 lines.",
    parameters: ReadParams,
    renderCall(args, theme) {
      return toolCall(theme, "slack_read", {
        primary: args.channel ?? args.file_id,
        details: [
          args.channel && args.file_id && `file ${args.file_id}`,
          args.message_ts && `thread ${args.message_ts}`,
          args.limit && `limit ${args.limit}`,
        ],
      });
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return text(await withAuth(ctx, signal, () => read(params, signal)));
    },
  });

  pi.registerTool({
    name: "slack_create_draft",
    label: "Create Slack draft",
    description:
      "Create an unsent Slack message draft. Never sends a message. Fails if the channel already has a draft.",
    promptGuidelines: ["Load the slack-message skill before writing a message for slack_create_draft."],
    parameters: CreateDraftParams,
    renderCall(args, theme) {
      return toolCall(theme, "slack_create_draft", {
        primary: args.channel,
        details: [args.thread_ts && `thread ${args.thread_ts}`],
        body: args.message,
      });
    },
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      return text(
        await withAuth(ctx, signal, async () =>
          callSlackTool(
            "slack_send_message_draft",
            {
              channel_id: await resolveChannel(params.channel, signal),
              message: params.message,
              ...(params.thread_ts ? { thread_ts: params.thread_ts } : {}),
            },
            signal,
          ),
        ),
      );
    },
  });
}
