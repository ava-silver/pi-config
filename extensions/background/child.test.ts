/**
 * Child reporter through a fake extension API: which turns reach the parent
 * and how parent messages reach the model.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendLine, channelPaths, isCompactionReply, isSubagentEvent } from "./src/channel.ts";
import { setupSubagentChild } from "./src/child.ts";
import type { SubagentEvent } from "./src/domain.ts";

type Handler = (event: Record<string, unknown>, ctx: ExtensionContext) => unknown;

function fakeChild(parentPid = process.pid, initialTools = ["read", "bash"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "child-test-"));
  fs.writeFileSync(channelPaths(dir).parentPid, String(parentPid));
  const handlers = new Map<string, Handler[]>();
  const sent: string[] = [];
  const calls: string[] = [];
  let activeTools = initialTools;
  const ctx = {
    model: undefined,
    sessionManager: { getSessionFile: () => "/tmp/s.jsonl", getBranch: () => [], getEntries: () => [] },
    getContextUsage: () => undefined,
    isIdle: () => true,
    compact: (options: { customInstructions?: string; onComplete?: (result: unknown) => void }) => {
      calls.push(`compact: ${options.customInstructions ?? ""}`);
      options.onComplete?.({ tokensBefore: 90_000, estimatedTokensAfter: 9_000 });
    },
    abort: () => calls.push("abort"),
    shutdown: () => calls.push("shutdown"),
  } as unknown as ExtensionContext;
  const fire = (type: string, event: Record<string, unknown> = {}) =>
    (handlers.get(type) ?? []).forEach((handler) => handler({ type, ...event }, ctx));
  const pi = {
    on: (type: string, handler: Handler) => handlers.set(type, [...(handlers.get(type) ?? []), handler]),
    registerTool: () => {},
    getActiveTools: () => activeTools,
    setActiveTools: (names: string[]) => {
      activeTools = names;
    },
    sendUserMessage: (text: string) => {
      sent.push(text);
      fire("input", { text, source: "extension" });
    },
  } as unknown as ExtensionAPI;
  setupSubagentChild(pi, dir);
  fire("session_start");
  const paths = channelPaths(dir);
  const events = (): SubagentEvent[] =>
    fs
      .readFileSync(paths.events, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
      .filter(isSubagentEvent);
  const turn = (text: string) => {
    fire("agent_start");
    fire("message_end", { message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });
    fire("agent_settled", { aborted: false });
  };
  /** Deliver a parent message through the inbox, as the parent backend does. */
  const fromParent = async (text: string) => {
    appendLine(paths.inbox, { type: "send", text });
    const before = sent.length;
    for (let i = 0; i < 100 && sent.length === before; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  const replies = () =>
    fs
      .readFileSync(paths.events, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
      .filter(isCompactionReply);
  return {
    paths,
    sent,
    calls,
    activeTools: () => activeTools,
    events,
    replies,
    fire,
    turn,
    fromParent,
    dispose: () => {
      fire("session_shutdown", { reason: "quit" });
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const runEvents = (events: SubagentEvent[]) =>
  events.filter((event) => event._tag === "RunStarted" || event._tag === "RunPaused" || event._tag === "RunSettled");

test("the child cannot ask the user directly or spawn subagents", () => {
  const child = fakeChild(process.pid, ["read", "ask_user", "subagent_spawn", "ask_parent"]);
  try {
    assert.deepEqual(child.activeTools(), ["read", "ask_parent"]);
  } finally {
    child.dispose();
  }
});

test("a turn the user starts in the child is not reported to the parent as a run", () => {
  const child = fakeChild();
  try {
    child.fire("input", { text: "rename the helper", source: "interactive" });
    child.turn("renamed");
    assert.deepEqual(runEvents(child.events()), []);
    assert.ok(child.events().some((event) => event._tag === "AssistantMessage"));
  } finally {
    child.dispose();
  }
});

test("parent messages reach the model labeled, and their turns are reported", async () => {
  const child = fakeChild();
  try {
    await child.fromParent("fix the test");
    assert.deepEqual(child.sent, ["<parent_agent>\nfix the test\n</parent_agent>"]);
    child.turn("fixed");
    assert.deepEqual(runEvents(child.events()), [
      { _tag: "RunStarted" },
      { _tag: "RunSettled", outcome: { _tag: "Completed", finalText: "fixed" } },
    ]);
  } finally {
    child.dispose();
  }
});

test("the child stops its run and exits when the parent process is gone", async () => {
  const child = fakeChild(spawnSync("true").pid);
  try {
    for (let i = 0; i < 40 && child.calls.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(child.calls, ["abort", "shutdown"]);
  } finally {
    child.dispose();
  }
});

test("a parent message that steers a user's turn makes that turn reported", async () => {
  const child = fakeChild();
  try {
    child.fire("input", { text: "look at x.rs", source: "interactive" });
    child.fire("agent_start");
    await child.fromParent("also check y.rs");
    child.fire("message_end", {
      message: { role: "assistant", content: [{ type: "text", text: "both fine" }], stopReason: "stop" },
    });
    child.fire("agent_settled", { aborted: false });
    assert.deepEqual(runEvents(child.events()), [
      { _tag: "RunStarted" },
      { _tag: "RunSettled", outcome: { _tag: "Completed", finalText: "both fine" } },
    ]);
  } finally {
    child.dispose();
  }
});

test("a parent compact command compacts the session and replies with token counts", async () => {
  const child = fakeChild();
  try {
    appendLine(child.paths.inbox, { type: "compact", id: "c1", instructions: "keep the plan" });
    for (let i = 0; i < 100 && child.replies().length === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(child.calls, ["compact: keep the plan"]);
    assert.deepEqual(child.replies(), [
      { type: "compacted", id: "c1", tokensBefore: 90_000, estimatedTokensAfter: 9_000 },
    ]);
    assert.deepEqual(runEvents(child.events()), []);
  } finally {
    child.dispose();
  }
});

test("user-interrupted runs pause instead of failing, update model metadata, and report when resumed", async () => {
  const child = fakeChild();
  try {
    await child.fromParent("fix the test");
    child.fire("agent_start");
    child.fire("agent_settled", { aborted: true });
    child.fire("model_select", {
      model: { provider: "anthropic", id: "claude-opus-5-5", contextWindow: 1_000_000 },
      previousModel: undefined,
      source: "set",
    });
    child.fire("input", { text: "continue", source: "interactive" });
    child.turn("fixed with new model");

    assert.deepEqual(runEvents(child.events()), [
      { _tag: "RunStarted" },
      { _tag: "RunPaused" },
      { _tag: "RunStarted" },
      { _tag: "RunSettled", outcome: { _tag: "Completed", finalText: "fixed with new model" } },
    ]);
    assert.ok(
      child
        .events()
        .some((event) => event._tag === "MetaChanged" && event.meta.modelLabel === "anthropic/claude-opus-5-5"),
    );
  } finally {
    child.dispose();
  }
});

test("a parent interrupt settles a running or user-paused run as Interrupted", async () => {
  const child = fakeChild();
  try {
    await child.fromParent("first task");
    child.fire("agent_start");
    appendLine(child.paths.inbox, { type: "interrupt" });
    for (let i = 0; i < 100 && !child.calls.includes("abort"); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    child.fire("agent_settled", { aborted: true });

    await child.fromParent("second task");
    child.fire("agent_start");
    child.fire("agent_settled", { aborted: true });
    appendLine(child.paths.inbox, { type: "interrupt" });
    for (let i = 0; i < 100 && runEvents(child.events()).length < 5; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));

    assert.deepEqual(runEvents(child.events()), [
      { _tag: "RunStarted" },
      { _tag: "RunSettled", outcome: { _tag: "Interrupted" } },
      { _tag: "RunStarted" },
      { _tag: "RunPaused" },
      { _tag: "RunSettled", outcome: { _tag: "Interrupted" } },
    ]);
  } finally {
    child.dispose();
  }
});

test("a user-started turn after a failed parent run resumes reporting to the parent", async () => {
  const child = fakeChild();
  try {
    await child.fromParent("fix the test");
    child.fire("agent_start");
    child.fire("message_end", {
      message: { role: "assistant", content: [], stopReason: "error", errorMessage: "rate limited" },
    });
    child.fire("agent_settled", { aborted: false });

    child.fire("input", { text: "continue", source: "interactive" });
    child.turn("fixed after retry");

    assert.deepEqual(runEvents(child.events()), [
      { _tag: "RunStarted" },
      { _tag: "RunSettled", outcome: { _tag: "Failed", errorText: "rate limited" } },
      { _tag: "RunStarted" },
      { _tag: "RunSettled", outcome: { _tag: "Completed", finalText: "fixed after retry" } },
    ]);
  } finally {
    child.dispose();
  }
});
