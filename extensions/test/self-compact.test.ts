import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionAPI, ToolDefinition, TurnEndEvent, TurnEndEventResult } from "@earendil-works/pi-coding-agent";

import { createSelfCompact, RESUME_MESSAGE, type Summarize } from "../self-compact.ts";

const usage = { input: 1, output: 1 } as never;

type ContextEntry = TurnEndEvent["context"]["contextEntries"][number];
const entry = (id: string, role: "user" | "assistant" | "toolResult", chars: number) =>
  ({
    sourceEntry: { type: "message", id },
    messages: [{ role, content: [{ type: "text", text: "x".repeat(chars) }] }],
  }) as unknown as ContextEntry;

function setup(summarize: Summarize = async () => ({ text: "the summary", usage })) {
  const tools = new Map<string, ToolDefinition>();
  type Handler = (event: unknown, ctx: unknown) => Promise<TurnEndEventResult | undefined> | void;
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerTool: (definition: ToolDefinition) => tools.set(definition.name, definition),
  } as unknown as ExtensionAPI;
  createSelfCompact(() => summarize)(pi);

  const ctx = (tokens: number | null) => ({
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    ui: { setWorkingMessage: () => {} },
  });
  const callTool = (id: string, tokens: number | null, instructions?: string, timing?: "now" | "after_reply") =>
    tools.get("compact_context")!.execute(id, { instructions, timing }, undefined, undefined, ctx(tokens) as never);
  const endTurn = (
    toolCallIds: string[],
    outcome: TurnEndEvent["outcome"] = "completed",
    contextEntries: ContextEntry[] = [],
  ) =>
    handlers.get("turn_end")!(
      {
        type: "turn_end",
        outcome,
        entries: [],
        continue: false,
        toolResults: toolCallIds.map((toolCallId) => ({ toolCallId })),
        context: { contextEntries },
      } as unknown as TurnEndEvent,
      ctx(null),
    );
  const settle = async (outcome: TurnEndEvent["outcome"] = "completed") => {
    const result = await handlers.get("agent_before_settle")!(
      { type: "agent_before_settle", outcome, entries: [], continue: false, context: { contextEntries: [] } },
      ctx(null),
    );
    await handlers.get("agent_settled")!({ type: "agent_settled", aborted: outcome === "aborted" }, ctx(null));
    return result;
  };
  const toolResult = async (tokens: number) => {
    const result = (await handlers.get("tool_result")!({ content: [{ type: "text", text: "out" }] }, ctx(tokens))) as
      | { content: { text: string }[] }
      | undefined;
    return result?.content.map((block) => block.text);
  };
  return { callTool, endTurn, settle, toolResult };
}

test("tool results report context size from 100k tokens and every 50k after", async () => {
  const { toolResult } = setup();
  const notice = (tokens: string) => ["out", `Context: ${tokens} of 1,000,000 tokens.`];
  assert.equal(await toolResult(99_999), undefined);
  assert.deepEqual(await toolResult(100_000), notice("100,000"));
  assert.equal(await toolResult(149_999), undefined);
  assert.deepEqual(await toolResult(260_000), notice("260,000"));
  assert.equal(await toolResult(40_000), undefined);
  assert.deepEqual(await toolResult(120_000), notice("120,000"));
});

test("compaction is refused below 100k context tokens", async () => {
  const { callTool, endTurn } = setup();
  await assert.rejects(callTool("c1", 99_999), /needs at least 100,000/);
  assert.equal(await endTurn(["c1"]), undefined);
});

test("a compaction request replaces the context with a summary at the end of the turn", async () => {
  let seenInstructions: string | undefined;
  const { callTool, endTurn } = setup(async (_messages, instructions) => {
    seenInstructions = instructions;
    return { text: "the summary", usage };
  });
  await callTool("c1", 150_000, "keep PR #12");

  assert.deepEqual(await endTurn(["other", "c1"]), {
    entries: [
      { type: "compaction", summary: "the summary", firstKeptEntryId: null, usage },
      { type: "custom_message", customType: "self-compact", content: RESUME_MESSAGE, display: false },
    ],
  });
  assert.equal(seenInstructions, "keep PR #12");
  assert.equal(await endTurn(["c1"]), undefined, "a request compacts once");
});

test("a failed summary leaves the context and tells the model", async () => {
  const { callTool, endTurn } = setup(async () => {
    throw new Error("rate limited");
  });
  await callTool("c1", 150_000);
  const result = await endTurn(["c1"]);
  assert.deepEqual(
    result?.entries?.map((entry) => entry.type),
    ["custom_message"],
  );
  assert.match(JSON.stringify(result), /compact_context failed: rate limited/);
});

test("an aborted turn drops the request", async () => {
  const { callTool, endTurn } = setup();
  await callTool("c1", 150_000);
  assert.equal(await endTurn(["c1"], "aborted"), undefined);
  assert.equal(await endTurn(["c1"]), undefined);
});

test("a compaction keeps the most recent 20k tokens and summarizes the rest", async () => {
  let summarizedChars = 0;
  const { callTool, endTurn } = setup(async (messages) => {
    summarizedChars = JSON.stringify(messages).length;
    return { text: "the summary", usage };
  });
  await callTool("c1", 150_000);
  const old = [entry("u1", "user", 400_000), entry("a1", "assistant", 400_000)];
  // ~20k tokens, starting at an assistant message so the tool result stays with its call.
  const recent = [
    entry("a2", "assistant", 20_000),
    entry("t2", "toolResult", 40_000),
    entry("a3", "assistant", 20_000),
  ];
  const result = await endTurn(["c1"], "completed", [...old, ...recent]);

  assert.equal(result?.entries?.[0]?.type === "compaction" && result.entries[0].firstKeptEntryId, "a2");
  assert.ok(summarizedChars > 800_000 && summarizedChars < 900_000, "only the older entries are summarized");
});

test("an after_reply request compacts when the run settles, not at the end of the turn", async () => {
  const { callTool, endTurn, settle } = setup();
  await callTool("c1", 150_000, undefined, "after_reply");
  assert.equal(await endTurn(["c1"]), undefined);
  assert.equal((await settle())?.entries?.[0]?.type, "compaction");
  assert.equal(await settle(), undefined, "a request compacts once");
});
