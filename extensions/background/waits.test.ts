import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";

import { BackgroundHub } from "./src/hub.ts";
import { BackgroundTasks } from "./src/tasks.ts";
import { setupTasks } from "./tasks.ts";
import { SLEEP_TIP, outputTail, setupWaits, sleepSeconds, summarize, waitFor, type CheckResult } from "./waits.ts";

const sequence = (results: CheckResult[]) => {
  let calls = 0;
  return async () => results[Math.min(calls++, results.length - 1)] as CheckResult;
};
const never = new AbortController().signal;

test("polls until the command exits 0", async () => {
  const result = await waitFor({
    check: sequence([
      { code: 1, output: "pending" },
      { code: 0, output: "done" },
    ]),
    intervalMs: 1,
    timeoutMs: 5_000,
    interrupt: never,
  });
  assert.equal(result.outcome, "met");
  assert.equal(result.checks, 2);
  assert.match(summarize(result), /Condition met[\s\S]*done/);
});

test("until matches output regardless of exit code", async () => {
  const result = await waitFor({
    check: sequence([
      { code: 8, output: "build pending" },
      { code: 1, output: "build fail" },
    ]),
    until: /pass|fail/,
    intervalMs: 1,
    timeoutMs: 5_000,
    interrupt: never,
  });
  assert.equal(result.outcome, "met");
  assert.equal(result.last?.output, "build fail");
});

test("times out with the last output when the condition never holds", async () => {
  const result = await waitFor({
    check: sequence([{ code: 1, output: "still pending" }]),
    intervalMs: 5,
    timeoutMs: 30,
    interrupt: never,
  });
  assert.equal(result.outcome, "timeout");
  assert.match(summarize(result), /Timed out[\s\S]*still pending/);
});

test("stops immediately when the command cannot run", async () => {
  const result = await waitFor({
    check: sequence([{ code: 127, output: "gh-typo: command not found" }]),
    intervalMs: 1,
    timeoutMs: 5_000,
    interrupt: never,
  });
  assert.equal(result.outcome, "unrunnable");
  assert.equal(result.checks, 1);
});

test("an interrupt ends a plain delay early", async () => {
  const interrupt = new AbortController();
  setTimeout(() => interrupt.abort(), 10);
  const result = await waitFor({ intervalMs: 1, timeoutMs: 60_000, interrupt: interrupt.signal });
  assert.equal(result.outcome, "interrupted");
  assert.ok(result.elapsedMs < 5_000);
});

test("cancellation rejects", async () => {
  const cancel = new AbortController();
  setTimeout(() => cancel.abort(), 10);
  await assert.rejects(waitFor({ intervalMs: 1, timeoutMs: 60_000, signal: cancel.signal, interrupt: never }));
});

test("sleepSeconds counts literal sleeps in polling commands", () => {
  assert.equal(sleepSeconds("sleep 60; gh pr checks 1"), 60);
  assert.equal(sleepSeconds("cd repo && sleep 4m"), 240);
  assert.equal(sleepSeconds("while true; do gh run view 1; sleep 90; done"), 90);
  assert.equal(sleepSeconds("bash -c 'sleep 60' >/dev/null; /bin/sleep 30>/dev/null"), 90);
  assert.equal(sleepSeconds("sleep $DELAY; echo nosleep 600"), 0);
});

test("the first long bash sleep in a session gets the wait tip", async () => {
  const { handlers } = setup();
  const toolResult = (command: string) =>
    handlers.get("tool_result")?.({
      toolName: "bash",
      input: { command },
      content: [{ type: "text", text: "ok" }],
    }) as { content: Array<{ text: string }> } | undefined;

  assert.equal(toolResult("sleep 5; ls"), undefined);
  assert.equal(toolResult("sleep 60; gh pr checks 1")?.content.at(-1)?.text, SLEEP_TIP);
  assert.equal(toolResult("sleep 60; gh pr checks 1"), undefined);
  handlers.get("session_start")?.({});
  assert.equal(toolResult("sleep 60; gh pr checks 1")?.content.at(-1)?.text, SLEEP_TIP);
});

test("the check at the deadline gets a full run", async () => {
  const start = Date.now();
  const result = await waitFor({
    check: async (signal: AbortSignal) => {
      await delay(10);
      return { code: Date.now() - start >= 25 && !signal.aborted ? 0 : 1, output: "" };
    },
    intervalMs: 20,
    timeoutMs: 30,
    interrupt: never,
  });
  assert.equal(result.outcome, "met");
});

interface SentMessage {
  message: { content: string; details: { outcome: string } };
  options: { deliverAs: string; triggerTurn: boolean };
}

const sessionCtx = { sessionManager: { getSessionId: () => "session-1" } };

const setup = (options = { backgroundAvailable: true }, startReason?: string) => {
  const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>();
  const tools = new Map<string, ToolDefinition>();
  const messages: SentMessage[] = [];
  const hub = new BackgroundHub();
  const tasks = new BackgroundTasks();
  const pi = {
    on: (name: string, handler: (event: unknown, ctx?: unknown) => unknown) => handlers.set(name, handler),
    registerTool: (definition: ToolDefinition) => tools.set(definition.name, definition),
    sendMessage: (message: SentMessage["message"], sendOptions: SentMessage["options"]) =>
      messages.push({ message, options: sendOptions }),
    events: { emit: () => {} },
  } as unknown as ExtensionAPI;
  setupWaits(pi, hub, tasks, options);
  setupTasks(pi, tasks);
  handlers.get("session_start")?.({ reason: startReason }, sessionCtx);
  const call = (name: string, params: Record<string, unknown>, ctx: { hasUI: boolean }, signal?: AbortSignal) =>
    tools.get(name)!.execute("call", params, signal, undefined, {
      cwd: process.cwd(),
      ...ctx,
    } as unknown as ExtensionToolContext);
  const run = (command: string, signal?: AbortSignal) =>
    call("wait", { command, timeout_seconds: 60 }, { hasUI: false }, signal);
  return {
    handlers,
    hub,
    tasks,
    messages,
    call,
    run,
    steer: () => handlers.get("input")?.({ text: "hi", streamingBehavior: "steer" }),
  };
};

const isRunning = (pattern: string) => spawnSync("pgrep", ["-f", pattern]).status === 0;

test("cancelling a wait kills the whole check process tree", async () => {
  const { run } = setup();
  const cancel = new AbortController();
  setTimeout(() => cancel.abort(), 300);
  await assert.rejects(run("sleep 7391; echo done", cancel.signal));
  await delay(200);
  assert.equal(isRunning("sleep 7391"), false);
});

test("a steering message ends a wait and kills the running check", async () => {
  const { run, steer } = setup();
  setTimeout(steer, 300);
  const result = await run("sleep 7392; echo done");
  assert.match(JSON.stringify(result.content), /a new user message arrived/);
  await delay(200);
  assert.equal(isRunning("sleep 7392"), false);
});

test("check output keeps only a bounded tail", () => {
  const tail = outputTail(10_000);
  for (let index = 0; index < 1_000; index++) tail.push(Buffer.from(`${String(index).padStart(999, "-")}\n`));
  const text = tail.text();
  assert.ok(text.length <= 11_000);
  assert.ok(text.endsWith("999\n"));
});

const text = (result: { content: Array<{ type: string; text?: string }> }) =>
  result.content.map((part) => part.text ?? "").join("\n");

test("an interactive wait returns at once, shows in the picker, and wakes the agent with its result", async () => {
  const { call, hub, messages } = setup();
  const started = await call(
    "wait",
    { command: "sleep 0.3; echo ready", interval_seconds: 5, title: "server", blocking: false },
    { hasUI: true },
  );
  assert.match(text(started), /Started wait w-1 "server"/);
  assert.equal(hub.hasAnyItems(), true);
  assert.equal(messages.length, 0);

  while (messages.length === 0) await delay(20);
  assert.match(messages[0]!.message.content, /Condition met[\s\S]*ready/);
  assert.deepEqual(messages[0]!.options, { deliverAs: "followUp", triggerTurn: true });
  assert.equal(hub.hasAnyItems(), false);
});

test("cancelling a background wait stops it without delivering a result", async () => {
  const { call, messages } = setup();
  await call("wait", { command: "sleep 7393; echo done", blocking: false }, { hasUI: true });
  await delay(200);
  assert.match(
    text(await call("background_tasks", { action: "cancel", ids: ["w-1"] }, { hasUI: true })),
    /Cancelled w-1/,
  );
  await delay(200);
  assert.equal(isRunning("sleep 7393"), false);
  assert.equal(messages.length, 0);
});

test("waits block by default, and terminal subagents block even with blocking false", async () => {
  for (const [options, params] of [
    [{ backgroundAvailable: true }, {}],
    [{ backgroundAvailable: false }, { blocking: false }],
  ] as const) {
    const { call, messages } = setup(options);
    const result = await call("wait", { command: "echo ready", ...params }, { hasUI: true });
    assert.match(text(result), /Condition met[\s\S]*ready/);
    assert.equal(messages.length, 0);
  }
});

test("until and interval_seconds need a command", async () => {
  const { call } = setup();
  for (const params of [{ until: "ready" }, { interval_seconds: 10 }, { ids: [], until: "ready" }]) {
    await assert.rejects(call("wait", params, { hasUI: false }), /apply only with command[\s\S]*rg -q/);
  }
});

test("without a timeout a delay lasts until a user message arrives", async () => {
  const { call, steer } = setup();
  setTimeout(steer, 200);
  const result = await call("wait", {}, { hasUI: true });
  assert.match(text(result), /Stopped waiting[\s\S]*a new user message arrived/);
});

test("without a timeout a command keeps polling until it succeeds", async () => {
  const result = await waitFor({
    check: sequence([
      ...Array.from({ length: 20 }, () => ({ code: 1, output: "pending" })),
      { code: 0, output: "ready" },
    ]),
    intervalMs: 1,
    interrupt: never,
  });
  assert.equal(result.outcome, "met");
  assert.equal(result.checks, 21);
});

test("a background wait survives /reload with its ID and deadline", async () => {
  const before = setup();
  await before.call("wait", { timeout_seconds: 1, title: "deploy", blocking: false }, { hasUI: true });
  await delay(500);
  before.handlers.get("session_shutdown")?.({ reason: "reload" }, sessionCtx);
  const reloadedAt = Date.now();
  const after = setup(undefined, "reload");

  assert.equal(after.hub.hasAnyItems(), true);
  while (after.messages.length === 0) await delay(20);
  assert.ok(Date.now() - reloadedAt < 900, "the restored wait keeps its original deadline");
  assert.match(after.messages[0]!.message.content, /Wait w-1 "deploy" finished\.\nWaited 1s\./);
  assert.equal(before.messages.length, 0);
  const next = await after.call("wait", { blocking: false }, { hasUI: true });
  assert.match(text(next), /Started wait w-2/);
  await after.call("background_tasks", { action: "cancel", ids: ["w-2"] }, { hasUI: true });
});

test("quitting does not carry background waits into the next session", async () => {
  const before = setup();
  await before.call("wait", { timeout_seconds: 1, blocking: false }, { hasUI: true });
  before.handlers.get("session_shutdown")?.({ reason: "quit" }, sessionCtx);
  const after = setup(undefined, "reload");
  assert.equal(after.hub.hasAnyItems(), false);
});

test("a wait on a task that did not survive /reload reports why it stopped", async () => {
  const before = setup();
  before.tasks.register("shells", {
    name: "shell",
    has: (id) => id === "tr-1",
    list: () => [],
    cancel: async () => [],
    settle: () => new Promise(() => {}),
    snapshot: async () => ({ text: "", pending: ["tr-1"] }),
  });
  await before.call("wait", { ids: ["tr-1"], blocking: false }, { hasUI: true });
  before.handlers.get("session_shutdown")?.({ reason: "reload" }, sessionCtx);
  const after = setup(undefined, "reload");

  assert.equal(after.hub.hasAnyItems(), false);
  assert.match(after.messages[0]!.message.content, /Wait w-1 stopped at \/reload: Unknown task id\(s\): tr-1/);
});
