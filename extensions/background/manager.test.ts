/**
 * End-to-end smoke tests: manager behavior exactly as the tool handlers drive
 * it. Uses a scripted stub session for deterministic, process-free runs, and
 * hand-built sessions where a test needs precise control over a backend.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { makeStubSpawn } from "./src/backends/stub.ts";
import type { EventSink, ParentContext, SpawnTask, SubagentSession } from "./src/domain.ts";
import { createSubagentManager, MAX_RUNNING, MAX_TRACKED, type SubagentManager } from "./src/manager.ts";
import { resumePiSession, spawnPiSession } from "./src/backends/pi.ts";
import { untilAborted } from "./src/tasks.ts";

const stubSpawn = makeStubSpawn({
  defaultModelLabel: "pi/stub",
  contextWindow: 200_000,
  toolName: "Bash",
  cadenceMs: 30,
});

const parent: ParentContext = {
  parentCwd: process.cwd(),
  projectTrusted: false,
};

function task(prompt: string): SpawnTask {
  return { prompt, title: "test", cwd: process.cwd(), parent };
}

async function withManager(run: (manager: SubagentManager) => Promise<void>) {
  const manager = createSubagentManager(stubSpawn);
  try {
    await run(manager);
  } finally {
    await manager.dispose();
  }
}

function fakeSession(overrides: Partial<SubagentSession> = {}): SubagentSession {
  return {
    meta: () => ({ modelLabel: "fake/model" }),
    send: async () => {},
    answer: async () => {},
    compact: () => Promise.resolve({ tokensBefore: 10 }),
    interrupt: async () => {},
    close: async () => {},
    ...overrides,
  };
}

/** A spawn whose session settles immediately with `finalText`. */
function settledSpawn(session: () => SubagentSession, finalText = "done") {
  return (_task: SpawnTask, onEvent: EventSink) => {
    onEvent({ _tag: "RunSettled", outcome: { _tag: "Completed", finalText } });
    return Promise.resolve(session());
  };
}

async function waitUntil(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(condition(), "condition was not met in time");
}

test("stub subagent completes and delivers a final result", async () => {
  await withManager(async (manager) => {
    const settled: Array<{ id: string; consumed: boolean }> = [];
    manager.view.setOnSettled((snap, consumed) => settled.push({ id: snap.id, consumed }));

    const snap = await manager.spawn(task("Say hello"));
    assert.equal(snap.status, "running");
    assert.ok(snap.meta.sessionFilePath);

    await manager.waitFor([snap.id]);
    const done = manager.view.get(snap.id);
    assert.ok(done);
    assert.equal(done.status, "done");
    assert.match(done.finalText, /\[stub\] completed: Say hello/);
    assert.ok(done.turns >= 2);
    assert.ok(done.transcript.some((item) => item.kind === "toolResult"));
    // The waitFor marked the settle as consumed.
    assert.deepEqual(settled, [{ id: snap.id, consumed: true }]);
  });
});

test("FAIL: prompts settle as errors; unconsumed settles are delivered", async () => {
  await withManager(async (manager) => {
    const settled: Array<{ id: string; consumed: boolean }> = [];
    manager.view.setOnSettled((snap, consumed) => settled.push({ id: snap.id, consumed }));

    const snap = await manager.spawn(task("FAIL: blow up please"));
    // Poll without wait-interest so the settle is delivered unconsumed.
    await waitUntil(() => manager.view.get(snap.id)?.status !== "running");
    const failed = manager.view.get(snap.id);
    assert.equal(failed?.status, "error");
    assert.match(failed?.errorText ?? "", /task failed/);
    assert.deepEqual(settled, [{ id: snap.id, consumed: false }]);
  });
});

test("cancel interrupts a running stub subagent", async () => {
  await withManager(async (manager) => {
    const snap = await manager.spawn(task("Long running task"));
    const report = await manager.cancel([snap.id]);
    assert.deepEqual(report, [{ id: snap.id, title: "test", status: "error", cancelled: true }]);
    assert.equal(manager.view.get(snap.id)?.errorText, "Run was aborted");
  });
});

test("the concurrency cap rejects a subagent over the limit", async () => {
  await withManager(async (manager) => {
    const spawns = await Promise.all(
      Array.from({ length: MAX_RUNNING }, (_, i) => manager.spawn(task(`Task ${i + 1}`))),
    );
    assert.equal(spawns.length, MAX_RUNNING);
    await assert.rejects(manager.spawn(task(`Task ${MAX_RUNNING + 1}`)), /Max \d+ subagents/);
  });
});

test("pi spawn fails fast without the parent model registry", async () => {
  const manager = createSubagentManager(spawnPiSession, resumePiSession);
  try {
    await assert.rejects(manager.spawn(task("needs a registry")), /model registry/);
    assert.equal(manager.view.list().filter((s) => s.status === "running").length, 0);
  } finally {
    await manager.dispose();
  }
});

test("idle restarts respect the concurrency cap", async () => {
  await withManager(async (manager) => {
    const settled = await manager.spawn(task("early finisher"));
    await manager.waitFor([settled.id]);
    await Promise.all(Array.from({ length: MAX_RUNNING }, (_, i) => manager.spawn(task(`Task ${i + 1}`))));
    await assert.rejects(manager.send(settled.id, "go again"), /Max \d+ subagents/);
    assert.equal(manager.view.get(settled.id)?.status, "done");
  });
});

test("a wait returns a question without a duplicate automatic delivery", async () => {
  await withManager(async (manager) => {
    const questions: Array<{ text: string; consumed: boolean }> = [];
    manager.view.setOnQuestion((_snap, question, consumed) => questions.push({ text: question.text, consumed }));

    const snap = await manager.spawn(task("ASK: Which API should I use?"));
    await manager.waitFor([snap.id]);

    const waiting = manager.view.get(snap.id);
    assert.equal(waiting?.status, "running");
    assert.deepEqual(
      waiting?.pendingQuestions.map((question) => question.text),
      ["Which API should I use?"],
    );
    assert.deepEqual(questions, [{ text: "Which API should I use?", consumed: true }]);

    const answered = await manager.message(snap.id, "Use the SDK API.");
    assert.equal(answered.kind, "answered");
    if (answered.kind === "answered") assert.equal(answered.question.text, "Which API should I use?");
    await manager.waitFor([snap.id]);

    const done = manager.view.get(snap.id);
    assert.equal(done?.status, "done");
    assert.deepEqual(done?.pendingQuestions, []);
    assert.match(done?.finalText ?? "", /Use the SDK API/);
  });
});

test("messaging a settled subagent reactivates it immediately", async () => {
  await withManager(async (manager) => {
    const snap = await manager.spawn(task("First turn"));
    await manager.waitFor([snap.id]);
    assert.equal(manager.view.get(snap.id)?.status, "done");

    await manager.send(snap.id, "Second turn");
    assert.equal(manager.view.get(snap.id)?.status, "running");
    await manager.waitFor([snap.id]);
    const afterSecond = manager.view.get(snap.id);
    assert.equal(afterSecond?.status, "done");
    assert.match(afterSecond?.finalText ?? "", /Second turn/);
    assert.ok(afterSecond?.lastActivityAt);
  });
});

test("compaction refuses running subagents and compacts settled ones", async () => {
  await withManager(async (manager) => {
    const running = await manager.spawn(task("Still going"));
    const refused = await manager.compact([running.id]);
    assert.match(refused[0]?.errorText ?? "", /still running/);

    await manager.waitFor([running.id]);
    const [compacted] = await manager.compact([running.id]);
    assert.deepEqual(compacted, { id: running.id, title: "test", tokensBefore: 50_000, estimatedTokensAfter: 5_000 });
    assert.equal(manager.view.get(running.id)?.usage.tokens, 5_000);
  });
});

test("removal refuses running subagents and untracks settled ones", async () => {
  await withManager(async (manager) => {
    const snap = await manager.spawn(task("Still going"));
    const [refused] = await manager.remove([snap.id]);
    assert.match(refused?.errorText ?? "", /still running/);
    assert.ok(manager.view.get(snap.id));

    await manager.waitFor([snap.id]);
    assert.deepEqual(await manager.remove([snap.id]), [{ id: snap.id, title: "test" }]);
    assert.equal(manager.view.get(snap.id), undefined);
    await assert.rejects(manager.send(snap.id, "again"), /no longer tracked/);
  });
});

test("aborting a wait releases its interest and leaves the subagent running", async () => {
  await withManager(async (manager) => {
    const settled: Array<{ id: string; consumed: boolean }> = [];
    manager.view.setOnSettled((snap, consumed) => settled.push({ id: snap.id, consumed }));
    const snap = await manager.spawn(task("Keep working"));

    const controller = new AbortController();
    const waiting = manager.waitFor([snap.id], undefined, controller.signal);
    controller.abort();
    await assert.rejects(waiting, /Wait aborted\. Subagents keep running\./);
    assert.equal(manager.view.get(snap.id)?.status, "running");

    await waitUntil(() => manager.view.get(snap.id)?.status === "done");
    assert.deepEqual(settled, [{ id: snap.id, consumed: false }]);
  });
});

test("events a backend emits while spawning are folded in order once it is tracked", async () => {
  const manager = createSubagentManager(async (_task, onEvent) => {
    onEvent({ _tag: "MetaChanged", meta: { sessionFilePath: "/tmp/early.jsonl" } });
    onEvent({ _tag: "UserMessage", text: "first" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    onEvent({ _tag: "AssistantMessage", parts: [{ type: "text", text: "second" }] });
    return fakeSession();
  });
  try {
    const snap = await manager.spawn(task("early events"));
    assert.equal(snap.meta.sessionFilePath, "/tmp/early.jsonl");
    assert.deepEqual(
      snap.transcript.map((item) => item.kind),
      ["user", "assistant"],
    );
    assert.equal(snap.turns, 1);
  } finally {
    await manager.dispose();
  }
});

test("restore tracks resumable records as idle and skips ones that cannot resume", async () => {
  const resumed: string[] = [];
  const manager = createSubagentManager(stubSpawn, (resumeTask, sessionFilePath, onEvent) => {
    if (sessionFilePath === "/tmp/broken.jsonl") return Promise.reject(new Error("resume failed"));
    resumed.push(resumeTask.title);
    onEvent({ _tag: "UserMessage", text: resumeTask.prompt });
    return Promise.resolve(fakeSession({ meta: () => ({ modelLabel: "fake/resumed", sessionFilePath }) }));
  });
  const record = {
    version: 1 as const,
    prompt: "Restore me",
    cwd: process.cwd(),
    createdAt: 1,
    finalText: "partial",
    meta: { sessionFilePath: "/tmp/restored.jsonl", contextWindow: 100_000 },
  };
  try {
    await manager.restore(
      [
        { ...record, id: "sa-1", title: "was running", status: "running", contextTokens: 4_000 },
        { ...record, id: "sa-2", title: "broken", status: "done", meta: { sessionFilePath: "/tmp/broken.jsonl" } },
        { ...record, id: "sa-3", title: "no session", status: "done", meta: {} },
      ],
      parent,
    );
    assert.deepEqual(resumed, ["was running"]);
    assert.deepEqual(
      manager.view.list().map((snap) => snap.id),
      ["sa-1"],
    );
    const restored = manager.view.get("sa-1");
    assert.equal(restored?.status, "paused");
    assert.equal(restored?.finalText, "partial");
    assert.equal(restored?.meta.modelLabel, "fake/resumed");
    assert.deepEqual(restored?.usage, { tokens: 4_000, contextWindow: 100_000 });
    assert.deepEqual(restored?.transcript, [{ kind: "user", text: "Restore me" }]);
  } finally {
    await manager.dispose();
  }
});

test("dispose closes every session even when one fails to close", async () => {
  const closed: string[] = [];
  let spawned = 0;
  const manager = createSubagentManager(
    settledSpawn(() => {
      const name = `s${++spawned}`;
      return fakeSession({
        close: () => {
          if (name === "s1") return Promise.reject(new Error("close failed"));
          closed.push(name);
          return Promise.resolve();
        },
      });
    }),
  );
  await manager.spawn(task("one"));
  await manager.spawn(task("two"));
  await manager.dispose();
  assert.deepEqual(closed, ["s2"]);
  assert.equal(manager.view.size(), 0);
});

test("aborting a compaction wait keeps the subagent compacting until compaction finishes", async () => {
  let finish: (() => void) | undefined;
  const sent: string[] = [];
  const manager = createSubagentManager(
    settledSpawn(() =>
      fakeSession({
        compact: () =>
          new Promise((resolve) => {
            finish = () => resolve({ tokensBefore: 100, estimatedTokensAfter: 10 });
          }),
        send: (text) => Promise.resolve(void sent.push(text)),
      }),
    ),
  );
  try {
    const snap = await manager.spawn(task("compact me"));
    const controller = new AbortController();
    const compacting = manager.compact([snap.id]);
    const waiting = untilAborted(compacting, controller.signal, "Compaction wait aborted.");
    controller.abort();
    await assert.rejects(waiting, /Compaction wait aborted\./);

    assert.equal(manager.view.get(snap.id)?.compacting, true);
    await assert.rejects(manager.send(snap.id, "too soon"), /is compacting/);

    finish?.();
    assert.deepEqual(await compacting, [{ id: snap.id, title: "test", tokensBefore: 100, estimatedTokensAfter: 10 }]);
    assert.equal(manager.view.get(snap.id)?.compacting, false);
    await manager.send(snap.id, "now");
    assert.deepEqual(sent, ["now"]);
  } finally {
    await manager.dispose();
  }
});

test("cancel resolves when dispose runs concurrently with a pending interrupt", async () => {
  let finishInterrupt: (() => void) | undefined;
  const manager = createSubagentManager(() =>
    Promise.resolve(
      fakeSession({
        interrupt: () =>
          new Promise<void>((resolve) => {
            finishInterrupt = resolve;
          }),
        close: () => {
          finishInterrupt?.();
          return Promise.resolve();
        },
      }),
    ),
  );
  const snap = await manager.spawn(task("hang"));
  const cancelling = manager.cancel([snap.id]);
  await manager.dispose();
  const report = await cancelling;
  assert.deepEqual(report, [{ id: snap.id, title: "?", status: "error", cancelled: true }]);
});

test("cancel force-settles and closes a session whose interrupt returns without settling", async () => {
  let closed = false;
  const manager = createSubagentManager(() =>
    Promise.resolve(
      fakeSession({
        interrupt: async () => {},
        close: () => {
          closed = true;
          return Promise.resolve();
        },
      }),
    ),
  );
  try {
    const snap = await manager.spawn(task("silent interrupt"));
    const report = await manager.cancel([snap.id]);
    assert.deepEqual(report, [{ id: snap.id, title: "test", status: "error", cancelled: true }]);
    assert.equal(closed, true);
    assert.match(manager.view.get(snap.id)?.errorText ?? "", /force-disposed/);
  } finally {
    await manager.dispose();
  }
});

test("pruning settled subagents skips one that is currently compacting", async () => {
  let finishCompact: (() => void) | undefined;
  let firstClosed = false;
  let index = 0;
  const manager = createSubagentManager(
    settledSpawn(() => {
      const isFirst = ++index === 1;
      return fakeSession({
        compact: () =>
          new Promise((resolve) => {
            finishCompact = () => resolve({ tokensBefore: 100, estimatedTokensAfter: 10 });
          }),
        close: () => {
          if (isFirst) firstClosed = true;
          return Promise.resolve();
        },
      });
    }),
  );
  try {
    const first = await manager.spawn(task("first"));
    const compacting = manager.compact([first.id]);
    for (let i = 0; i < MAX_TRACKED + 2; i++) await manager.spawn(task(`other-${i}`));
    assert.ok(manager.view.get(first.id));
    assert.equal(firstClosed, false);
    finishCompact?.();
    await compacting;
  } finally {
    await manager.dispose();
  }
});
