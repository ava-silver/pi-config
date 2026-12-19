/**
 * Terminal backend through a real manager. A fake terminal host records
 * calls and, on `start`, starts a scripted child that speaks the channel protocol.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { makeTerminalBackend, type TerminalHost } from "./src/backends/terminal.ts";
import { appendLine, CHANNEL_ENV, channelPaths, isParentCommand, tailJsonl } from "./src/channel.ts";
import type { SpawnTask, SubagentEvent } from "./src/domain.ts";
import { createSubagentManager, type SubagentManager } from "./src/manager.ts";

/** Scripted child: answers each send with "echo: <text>"; "ASK" asks the parent first; "HANG" never settles; "PAUSE" pauses until resumed or interrupted; compactions succeed. */
function startChild(dir: string, sessionFile: string) {
  const paths = channelPaths(dir);
  const emit = (event: SubagentEvent) => appendLine(paths.events, event);
  const settle = (finalText: string) => {
    emit({ _tag: "AssistantMessage", parts: [{ type: "text", text: finalText }] });
    emit({ _tag: "RunSettled", outcome: { _tag: "Completed", finalText } });
  };
  let paused = false;
  emit({ _tag: "MetaChanged", meta: { sessionFilePath: sessionFile } });
  const stop = tailJsonl(paths.inbox, (value) => {
    if (!isParentCommand(value)) return;
    if (value.type === "send") {
      paused = false;
      emit({ _tag: "RunStarted" });
      emit({ _tag: "UserMessage", text: value.text });
      if (value.text === "HANG") return;
      if (value.text === "PAUSE") {
        paused = true;
        emit({ _tag: "RunPaused" });
        return;
      }
      if (value.text === "ASK") emit({ _tag: "QuestionAsked", question: { id: "q-1", text: "Which file?" } });
      else settle(`echo: ${value.text}`);
    } else if (value.type === "answer") {
      emit({ _tag: "QuestionClosed", questionId: value.questionId });
      settle(`answered: ${value.text}`);
    } else if (value.type === "interrupt" && paused) {
      paused = false;
      emit({ _tag: "RunSettled", outcome: { _tag: "Interrupted" } });
    } else if (value.type === "compact") {
      appendLine(paths.events, { type: "compacted", id: value.id, tokensBefore: 80_000, estimatedTokensAfter: 8_000 });
    }
  });
  return {
    stop,
    resumeFromUser: (finalText: string) => {
      paused = false;
      emit({ _tag: "RunStarted" });
      settle(finalText);
    },
  };
}

interface FakeHost {
  readonly host: TerminalHost;
  readonly calls: string[][];
  /** Make every terminal report as finished, as if its pi exited. */
  exitAll(): void;
  /** Simulate the user resuming the most recently started child in its terminal. */
  resumeLatest(finalText: string): void;
  stop(): void;
}

function fakeHost(): FakeHost {
  const calls: string[][] = [];
  const children: Array<ReturnType<typeof startChild>> = [];
  let live = true;
  let terminals = 0;
  const host: TerminalHost = {
    start: ({ env, command }) => {
      calls.push(["start", ...command]);
      const dir = env[CHANNEL_ENV];
      assert.ok(dir, "the child gets its channel");
      live = true;
      children.push(startChild(dir, "/tmp/child-session.jsonl"));
      return Promise.resolve(`t${++terminals}`);
    },
    isLive: () => Promise.resolve(live),
    stop: (address) => Promise.resolve(void calls.push(["stop", address])),
  };
  return {
    host,
    calls,
    exitAll: () => {
      live = false;
    },
    resumeLatest: (finalText) => children.at(-1)?.resumeFromUser(finalText),
    stop: () => children.forEach((child) => child.stop()),
  };
}

function task(prompt: string): SpawnTask {
  return {
    prompt,
    title: "Fix the widget",
    cwd: process.cwd(),
    parent: { parentCwd: process.cwd(), projectTrusted: true },
  };
}

async function withManager(run: (manager: SubagentManager, fake: FakeHost) => Promise<void>) {
  const fake = fakeHost();
  const backend = makeTerminalBackend({ host: fake.host, piCommand: ["pi"] });
  const manager = createSubagentManager(backend.spawn, backend.resume);
  try {
    await run(manager, fake);
  } finally {
    await manager.dispose();
    fake.stop();
  }
}

test("a terminal subagent runs its prompt in a new terminal and is removed with the parent", async () => {
  const fake = fakeHost();
  const backend = makeTerminalBackend({ host: fake.host, piCommand: ["pi"] });
  const manager = createSubagentManager(backend.spawn, backend.resume);
  const snap = await manager.spawn(task("Say hello"));
  await manager.waitFor([snap.id]);

  const done = manager.view.get(snap.id);
  assert.equal(done?.status, "done");
  assert.equal(done?.finalText, "echo: Say hello");
  assert.equal(done?.meta.sessionFilePath, "/tmp/child-session.jsonl");

  await manager.dispose();
  fake.stop();
  assert.deepEqual(
    fake.calls.filter(([command]) => command === "stop"),
    [["stop", "t1"]],
  );
});

test("ask_parent questions reach the parent and answers reach the child", async () => {
  await withManager(async (manager) => {
    const snap = await manager.spawn(task("ASK"));
    await manager.waitFor([snap.id]);
    assert.equal(manager.view.get(snap.id)?.pendingQuestions[0]?.text, "Which file?");

    const result = await manager.message(snap.id, "src/widget.ts");
    assert.equal(result.kind, "answered");
    await manager.waitFor([snap.id]);
    assert.equal(manager.view.get(snap.id)?.finalText, "answered: src/widget.ts");
  });
});

test("messaging a terminal subagent whose pi exited starts it again on its session file", async () => {
  await withManager(async (manager, fake) => {
    const snap = await manager.spawn(task("first"));
    await manager.waitFor([snap.id]);
    fake.exitAll();

    await manager.message(snap.id, "second");
    await manager.waitFor([snap.id]);
    assert.equal(manager.view.get(snap.id)?.finalText, "echo: second");
    const runs = fake.calls.filter(([command]) => command === "start");
    assert.equal(runs.length, 2);
    assert.ok(runs[1]?.join(" ").includes("--session /tmp/child-session.jsonl"));
  });
});

test("a subagent whose terminal closes mid-run continues in a new terminal on its session file", async () => {
  await withManager(async (manager, fake) => {
    const snap = await manager.spawn(task("HANG"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    fake.exitAll();

    await manager.waitFor([snap.id]);
    assert.match(manager.view.get(snap.id)?.finalText ?? "", /^echo: .*Continue where you left off/);
    const runs = fake.calls.filter(([command]) => command === "start");
    assert.equal(runs.length, 2);
    assert.ok(runs[1]?.join(" ").includes("--session /tmp/child-session.jsonl"));
  });
});

test("opening a subagent whose pi exited starts it again before showing its terminal", async () => {
  const fake = fakeHost();
  const opened: string[] = [];
  const backend = makeTerminalBackend({
    host: { ...fake.host, open: (address) => Promise.resolve(void opened.push(address)) },
    piCommand: ["pi"],
  });
  const manager = createSubagentManager(backend.spawn, backend.resume);
  try {
    const snap = await manager.spawn(task("first"));
    await manager.waitFor([snap.id]);
    fake.exitAll();

    assert.equal(await manager.open(snap.id), true);
    assert.deepEqual(opened, ["t2"]);
    assert.equal(manager.view.get(snap.id)?.status, "done");
  } finally {
    await manager.dispose();
    fake.stop();
  }
});

test("compacting a live terminal subagent uses its terminal and does not start a run", async () => {
  await withManager(async (manager, fake) => {
    const snap = await manager.spawn(task("first"));
    await manager.waitFor([snap.id]);

    const [result] = await manager.compact([snap.id], "Keep the widget plan");
    assert.equal(result?.tokensBefore, 80_000);
    assert.equal(manager.view.get(snap.id)?.status, "done");
    assert.equal(fake.calls.filter(([command]) => command === "start").length, 1);
  });
});

test("compacting a terminal subagent whose pi exited starts it on its session file", async () => {
  await withManager(async (manager, fake) => {
    const snap = await manager.spawn(task("first"));
    await manager.waitFor([snap.id]);
    fake.exitAll();

    const [result] = await manager.compact([snap.id]);
    assert.equal(result?.estimatedTokensAfter, 8_000);
    assert.equal(manager.view.get(snap.id)?.status, "done");
    const runs = fake.calls.filter(([command]) => command === "start");
    assert.equal(runs.length, 2);
    assert.ok(runs[1]?.join(" ").includes("--session /tmp/child-session.jsonl"));
  });
});

test("restored terminal subagents replay their session file without starting a terminal", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-restore-"));
  const sessionFile = path.join(dir, "session.jsonl");
  const header = { type: "session", version: 3, id: "s1", timestamp: new Date().toISOString(), cwd: process.cwd() };
  const message = (id: string, parentId: string | null, body: Record<string, unknown>) => ({
    type: "message",
    id,
    parentId,
    timestamp: new Date().toISOString(),
    message: body,
  });
  fs.writeFileSync(
    sessionFile,
    [
      header,
      message("a", null, { role: "user", content: "Say hello", timestamp: 1 }),
      message("b", "a", {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
        api: "x",
        provider: "x",
        model: "x",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0.5 } },
        stopReason: "stop",
        timestamp: 2,
      }),
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  try {
    await withManager(async (manager, fake) => {
      await manager.restore(
        [
          {
            version: 1,
            id: "sa-3",
            title: "Fix the widget",
            prompt: "Say hello",
            cwd: process.cwd(),
            status: "done",
            createdAt: 1,
            finalText: "hello",
            contextTokens: 12_000,
            meta: { sessionFilePath: sessionFile, contextWindow: 1_000_000 },
          },
        ],
        { parentCwd: process.cwd(), projectTrusted: true },
      );
      // The replayed transcript is emitted while the session starts, before restore registers it.
      const restored = manager.view.get("sa-3");
      assert.deepEqual(
        restored?.transcript.map((item) => item.kind),
        ["user", "assistant"],
      );
      assert.equal(restored?.cost, 0.5);
      assert.deepEqual(restored?.usage, { tokens: 12_000, contextWindow: 1_000_000 });
      assert.equal(fake.calls.filter(([command]) => command === "start").length, 0);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a user-paused terminal subagent does not settle as failed and finishes once resumed", async () => {
  await withManager(async (manager, fake) => {
    const settled: string[] = [];
    manager.view.setOnSettled((snap) => settled.push(`${snap.id}:${snap.status}`));

    const snap = await manager.spawn(task("PAUSE"));
    for (let i = 0; i < 50 && manager.view.get(snap.id)?.status !== "paused"; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(manager.view.get(snap.id)?.status, "paused");
    assert.equal(manager.view.get(snap.id)?.userInterrupts, 1);
    assert.deepEqual(settled, []);

    const waiting = manager.waitFor([snap.id]);
    fake.resumeLatest("finished after user resume");
    await waiting;

    const done = manager.view.get(snap.id);
    assert.equal(done?.status, "done");
    assert.equal(done?.userInterrupts, 1);
    assert.equal(done?.finalText, "finished after user resume");
    assert.deepEqual(settled, [`${snap.id}:done`]);
  });
});

test("cancelling a user-paused terminal subagent settles it as interrupted", async () => {
  await withManager(async (manager) => {
    const snap = await manager.spawn(task("PAUSE"));
    for (let i = 0; i < 50 && manager.view.get(snap.id)?.status !== "paused"; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(manager.view.get(snap.id)?.status, "paused");

    const report = await manager.cancel([snap.id]);
    assert.deepEqual(report, [{ id: snap.id, title: "Fix the widget", status: "error", cancelled: true }]);
    assert.equal(manager.view.get(snap.id)?.errorText, "Run was aborted");
  });
});

test("closing a terminal session during a pending send check does not launch a new terminal", async () => {
  const fake = fakeHost();
  let releaseLive: ((live: boolean) => void) | undefined;
  let holdLive = false;
  const backend = makeTerminalBackend({
    host: {
      ...fake.host,
      isLive: (address) =>
        holdLive
          ? new Promise<boolean>((resolve) => {
              releaseLive = resolve;
            })
          : fake.host.isLive(address),
    },
    piCommand: ["pi"],
  });
  let settled = false;
  const session = await backend.spawn(task("first"), (event) => {
    if (event._tag === "RunSettled") settled = true;
  });
  for (let i = 0; i < 50 && !settled; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, true);
  holdLive = true;
  const sending = session.send("second");
  await session.close();
  releaseLive?.(false);
  await assert.rejects(sending, /closed/);
  fake.stop();
  assert.equal(fake.calls.filter(([command]) => command === "start").length, 1);
  assert.deepEqual(
    fake.calls.filter(([command]) => command === "stop"),
    [["stop", "t1"]],
  );
});

test("concurrent open and compact after exit launch only one replacement terminal", async () => {
  const fake = fakeHost();
  let startCount = 0;
  let releaseSecond: (() => void) | undefined;
  const backend = makeTerminalBackend({
    host: {
      ...fake.host,
      start: async (spec) => {
        startCount++;
        if (startCount === 2) {
          await new Promise<void>((resolve) => {
            releaseSecond = resolve;
          });
        }
        return fake.host.start(spec);
      },
      open: async () => {},
    },
    piCommand: ["pi"],
  });
  let settled = false;
  const session = await backend.spawn(task("first"), (event) => {
    if (event._tag === "RunSettled") settled = true;
  });
  for (let i = 0; i < 50 && !settled; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  fake.exitAll();

  const opening = session.open?.();
  const compacting = session.compact();
  await new Promise((resolve) => setTimeout(resolve, 30));
  releaseSecond?.();
  await opening;
  const compacted = await compacting;
  assert.equal(compacted.tokensBefore, 80_000);
  await session.close();
  fake.stop();
  assert.equal(fake.calls.filter(([command]) => command === "start").length, 2);
  assert.deepEqual(
    fake.calls.filter(([command]) => command === "stop"),
    [["stop", "t2"]],
  );
});
