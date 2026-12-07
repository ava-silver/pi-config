import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";

import waitExtension, { SLEEP_TIP, outputTail, sleepSeconds, summarize, waitFor, type CheckResult } from "../wait.ts";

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
  const handlers = new Map<string, (event: unknown) => unknown>();
  waitExtension({
    on: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler),
    registerTool: () => {},
  } as unknown as ExtensionAPI);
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
    check: async (signal) => {
      await delay(10);
      return { code: Date.now() - start >= 25 && !signal.aborted ? 0 : 1, output: "" };
    },
    intervalMs: 20,
    timeoutMs: 30,
    interrupt: never,
  });
  assert.equal(result.outcome, "met");
});

const registerWaitTool = () => {
  const handlers = new Map<string, (event: unknown) => unknown>();
  let tool: ToolDefinition | undefined;
  waitExtension({
    on: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler),
    registerTool: (definition: ToolDefinition) => {
      tool = definition;
    },
  } as unknown as ExtensionAPI);
  assert.ok(tool);
  const run = (command: string, signal?: AbortSignal) =>
    tool!.execute("call", { command, timeout_seconds: 60 }, signal, undefined, {
      cwd: process.cwd(),
    } as ExtensionToolContext);
  return { run, steer: () => handlers.get("input")?.({ text: "hi", streamingBehavior: "steer" }) };
};

const isRunning = (pattern: string) => spawnSync("pgrep", ["-f", pattern]).status === 0;

test("cancelling a wait kills the whole check process tree", async () => {
  const { run } = registerWaitTool();
  const cancel = new AbortController();
  setTimeout(() => cancel.abort(), 300);
  await assert.rejects(run("sleep 7391; echo done", cancel.signal));
  await delay(200);
  assert.equal(isRunning("sleep 7391"), false);
});

test("a steering message ends a wait and kills the running check", async () => {
  const { run, steer } = registerWaitTool();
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
