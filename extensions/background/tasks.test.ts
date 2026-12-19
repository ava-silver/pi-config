import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createEventBus, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";

import { BackgroundHub } from "./src/hub.ts";
import { BackgroundTasks, type TaskKind } from "./src/tasks.ts";
import { setupShells } from "./shells.ts";
import { setupTasks } from "./tasks.ts";
import { setupWaits } from "./waits.ts";

interface SentMessage {
  content: string;
}

/** Shells, waits, and background_tasks wired together the way index.ts wires them. */
function setup() {
  const tools = new Map<string, ToolDefinition>();
  const messages: SentMessage[] = [];
  const handlers = new Map<string, (event: unknown) => unknown>();
  const pi = {
    on: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler),
    events: createEventBus(),
    registerTool: (definition: ToolDefinition) => tools.set(definition.name, definition),
    sendMessage: (message: SentMessage) => messages.push(message),
  } as unknown as ExtensionAPI;
  const hub = new BackgroundHub();
  const tasks = new BackgroundTasks();
  setupShells(pi, hub, tasks);
  setupWaits(pi, hub, tasks, { backgroundAvailable: true });
  setupTasks(pi, tasks);
  const call = async (name: string, params: Record<string, unknown>, hasUI = false) => {
    const result = await tools
      .get(name)!
      .execute("call", params, undefined, undefined, { cwd: process.cwd(), hasUI } as never);
    return {
      text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
      details: result.details as { id?: string },
    };
  };
  const startShell = async (command: string, signal?: AbortSignal) =>
    (
      await tools
        .get("background_shell_run")!
        .execute("call", { command, title: command }, signal, undefined, { cwd: process.cwd(), hasUI: false } as never)
    ).details as { id?: string };
  return {
    call,
    messages,
    startShell: async (command: string, signal?: AbortSignal) => (await startShell(command, signal)).id!,
  };
}

test("waiting on a shell id reports its exit status and output", async () => {
  const { call, startShell } = setup();
  const id = await startShell("echo building; sleep 0.2; exit 3");
  const { text } = await call("wait", { ids: [id] });
  assert.match(text, new RegExp(`${id} .* exited 3`));
  assert.match(text, /building/);
  assert.match(text, /Output log: /);
});

test("a background wait on a shell id wakes the agent with its exit", async () => {
  const { call, messages, startShell } = setup();
  const id = await startShell("sleep 0.2; echo ok");
  assert.match((await call("wait", { ids: [id], blocking: false }, true)).text, /Started wait w-1/);
  assert.match((await call("background_tasks", { action: "list" })).text, /w-1 \[running\]/);
  while (messages.length === 0) await delay(20);
  assert.match(messages[0]!.content, new RegExp(`Wait w-1 .* finished[\\s\\S]*${id} .* exited 0[\\s\\S]*ok`));
});

test("waiting on a wait id returns its summary instead of a separate message", async () => {
  const { call, messages } = setup();
  await call("wait", { timeout_seconds: 1, title: "short delay", blocking: false }, true);
  const { text } = await call("wait", { ids: ["w-1"] });
  assert.match(text, /w-1 "short delay" finished[\s\S]*Waited/);
  assert.equal(messages.length, 0);
});

test("wait rejects command and ids together, and unknown ids", async () => {
  const { call } = setup();
  await assert.rejects(call("wait", { command: "true", ids: ["tr-1"] }), /either command or ids/);
  await assert.rejects(call("wait", { ids: ["sa-9"] }), /Unknown task id\(s\): sa-9/);
});

test("background_tasks lists and cancels shells and waits in one call, skipping finished ids", async () => {
  const { call, messages, startShell } = setup();
  const shell = await startShell("sleep 30");
  await call("wait", { timeout_seconds: 60, title: "long delay", blocking: false }, true);

  const listed = (await call("background_tasks", { action: "list" })).text;
  assert.match(listed, new RegExp(`${shell} \\[running\\]`));
  assert.match(listed, /w-1 \[running\] "long delay"/);

  const cancelled = (await call("background_tasks", { action: "cancel", ids: [shell, "w-1", "w-9"] })).text;
  assert.match(cancelled, new RegExp(`Killed ${shell}`));
  assert.match(cancelled, /Cancelled w-1 "long delay"/);
  assert.match(cancelled, /w-9 is not a running task/);
  await assert.rejects(call("background_tasks", { action: "cancel", ids: ["w-9"] }), /Unknown task id\(s\): w-9/);
  assert.equal((await call("background_tasks", { action: "list" })).text, "No background tasks.");
  assert.equal(messages.length, 0);
});

test("compact and remove reject ids that are not subagents", async () => {
  const { call, startShell } = setup();
  const shell = await startShell("sleep 30");
  await call("wait", { timeout_seconds: 60, blocking: false }, true);
  for (const action of ["compact", "remove"]) {
    await assert.rejects(call("background_tasks", { action, ids: [shell, "w-1"] }), /applies only to subagents/);
  }
  await assert.rejects(call("background_tasks", { action: "remove" }), /at least one task id/);
  assert.match((await call("background_tasks", { action: "list" })).text, new RegExp(`${shell} \\[running\\]`));
  await call("background_tasks", { action: "cancel", ids: [shell, "w-1"] });
});

test("a timed-out wait on ids reports the shells that exited and lists the ones still running", async () => {
  const { call, startShell } = setup();
  const quick = await startShell("echo quick-done");
  const slow = await startShell("sleep 30");
  const { text } = await call("wait", { ids: [quick, slow], timeout_seconds: 1 });
  assert.match(text, new RegExp(`Timed out after 1s\\. Still running \\(they keep running\\): ${slow}\\.`));
  assert.match(text, new RegExp(`${quick} .* exited 0[\\s\\S]*quick-done`));
  assert.match((await call("background_tasks", { action: "list" })).text, new RegExp(`${slow} \\[running\\]`));
  await call("background_tasks", { action: "cancel", ids: [slow] });
});

test("a timed-out wait on ids still reports a wait that finished while it was awaited", async () => {
  const { call, messages, startShell } = setup();
  await call("wait", { timeout_seconds: 1, title: "short delay", blocking: false }, true);
  const slow = await startShell("sleep 30");
  const { text } = await call("wait", { ids: ["w-1", slow], timeout_seconds: 2 });
  assert.match(text, new RegExp(`Still running \\(they keep running\\): ${slow}`));
  assert.match(text, /w-1 "short delay" finished[\s\S]*Waited/);
  assert.equal(messages.length, 0);
  await call("background_tasks", { action: "cancel", ids: [slow] });
});

test("aborting the turn signal after background_shell_run returns keeps the shell running", async () => {
  const { call, startShell } = setup();
  const controller = new AbortController();
  const id = await startShell("sleep 30", controller.signal);
  controller.abort();
  await delay(100);
  assert.match((await call("background_tasks", { action: "list" })).text, new RegExp(`${id} \\[running\\]`));
  await call("background_tasks", { action: "cancel", ids: [id] });
});

test("settling aborts sibling kinds when one kind rejects", async () => {
  const tasks = new BackgroundTasks();
  let siblingAborted = false;
  tasks.register("fail", {
    name: "fail",
    has: (id) => id.startsWith("f-"),
    list: () => [],
    cancel: () => Promise.resolve([]),
    settle: () => Promise.reject(new Error("boom")),
    snapshot: () => Promise.resolve({ text: "", pending: [] }),
  });
  tasks.register("slow", {
    name: "slow",
    has: (id) => id.startsWith("s-"),
    list: () => [],
    cancel: () => Promise.resolve([]),
    settle: (_ids, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => {
          siblingAborted = true;
          reject(new Error("aborted"));
        }),
      ),
    snapshot: () => Promise.resolve({ text: "", pending: [] }),
  });
  await assert.rejects(
    tasks.settle(["f-1", "s-1"], {
      signal: new AbortController().signal,
      stop: new AbortController().signal,
    }),
    /boom/,
  );
  assert.equal(siblingAborted, true);
});

test("settling keeps results that a stopped kind already consumed", async () => {
  const tasks = new BackgroundTasks();
  const kind = (name: string, settles: boolean): TaskKind => ({
    name,
    has: (id) => id.startsWith(name),
    list: () => [],
    cancel: () => Promise.resolve([]),
    settle: (ids, signal) =>
      settles
        ? Promise.resolve(`${ids[0]} done`)
        : new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    snapshot: (ids) => Promise.resolve({ text: `${ids[0]} partial`, pending: [`${ids[0]}-late`] }),
  });
  tasks.register("a", kind("a", true));
  tasks.register("b", kind("b", false));
  const stop = AbortSignal.timeout(50);
  const result = await tasks.settle(["a-1", "b-1"], { signal: new AbortController().signal, stop });
  assert.deepEqual(result, { text: "a-1 done\n\n---\n\nb-1 partial", pending: ["b-1-late"] });

  const cancel = new AbortController();
  setTimeout(() => cancel.abort(), 20);
  await assert.rejects(tasks.settle(["b-1"], { signal: cancel.signal, stop: new AbortController().signal }), /aborted/);
});
