import assert from "node:assert/strict";
import test from "node:test";
import { describeSubagentProgress, hasLiveSubagentOwner, restorableSubagents } from "./subagents.ts";
import { wrapParentMessage } from "./src/channel.ts";
import type { PersistedSubagent, SubagentSnapshot } from "./src/domain.ts";

function record(status: PersistedSubagent["status"], ownerPid: number): PersistedSubagent {
  return {
    version: 1,
    ownerPid,
    id: "sa-1",
    title: "test",
    prompt: "test",
    cwd: process.cwd(),
    status,
    createdAt: Date.now(),
    finalText: "",
    meta: { sessionFilePath: "/tmp/subagent.jsonl" },
  };
}

test("a running subagent owned by a live process starts a fresh session", () => {
  assert.equal(hasLiveSubagentOwner([record("running", process.pid)]), true);
  assert.equal(hasLiveSubagentOwner([record("done", process.pid)]), false);
});

test("removed subagents are not restored, but their ids stay reserved", () => {
  const entry = (data: unknown) => ({ type: "custom", customType: "background-subagent-state", data });
  const removal = entry({ version: 1, id: "sa-1", removed: true });
  const removed = restorableSubagents([entry(record("done", 1)), removal]);
  assert.deepEqual([...removed.records.keys()], []);
  assert.equal(removed.highestId, 1);
  const readded = restorableSubagents([entry(record("done", 1)), removal, entry(record("done", 1))]);
  assert.deepEqual([...readded.records.keys()], ["sa-1"]);
});

function snapshot(overrides: Partial<SubagentSnapshot> = {}): SubagentSnapshot {
  const now = Date.now();
  return {
    id: "sa-1",
    title: "Sleep test",
    prompt: "run sleep 300",
    cwd: "/repo",
    status: "running",
    createdAt: now,
    lastActivityAt: now,
    meta: { modelLabel: "openai/gpt-6-luna" },
    usage: { tokens: 8_000, contextWindow: 272_000 },
    cost: 0,
    transcript: [{ kind: "user", text: wrapParentMessage("run sleep 300") }],
    liveTools: [{ toolId: "t1", name: "bash", argsPreview: "sleep 300" }],
    queued: [],
    pendingQuestions: [],
    compacting: false,
    finalText: "",
    turns: 1,
    userInterrupts: 0,
    ...overrides,
  };
}

test("progress listing stays minimal for an uninterrupted subagent", () => {
  const line = describeSubagentProgress(snapshot());
  assert.match(line, /running bash -- sleep 300$/);
  assert.doesNotMatch(line, /interrupt|message|last reply/);
});

test("progress listing surfaces user interrupts, follow-up messages, and the reply while running", () => {
  const line = describeSubagentProgress(
    snapshot({
      userInterrupts: 1,
      transcript: [
        { kind: "user", text: wrapParentMessage("run sleep 300") },
        { kind: "assistant", parts: [{ type: "toolCall", toolId: "t1", name: "bash", argsPreview: "sleep 300" }] },
        { kind: "toolResult", toolId: "t1", name: "bash", isError: true, outputPreview: "Command aborted" },
        { kind: "user", text: "what model are you?" },
        {
          kind: "assistant",
          parts: [
            { type: "text", text: "I'm GPT-6 Luna." },
            { type: "toolCall", toolId: "t2", name: "bash", argsPreview: "sleep 300" },
          ],
        },
      ],
    }),
  );
  assert.ok(line.includes("running bash -- sleep 300"));
  assert.ok(line.includes("1 user interrupt"));
  assert.ok(line.includes('1 user message: "what model are you?"'));
  assert.ok(line.includes('last reply: "I\'m GPT-6 Luna."'));
});

test("progress listing reports multiple messages with source and omits reply text once finished", () => {
  const line = describeSubagentProgress(
    snapshot({
      status: "done",
      liveTools: [],
      userInterrupts: 2,
      transcript: [
        { kind: "user", text: wrapParentMessage("run sleep 300") },
        { kind: "user", text: "what model are you?" },
        { kind: "assistant", parts: [{ type: "text", text: "I'm GPT-6 Luna." }] },
        { kind: "user", text: wrapParentMessage("wrap up") },
        { kind: "assistant", parts: [{ type: "text", text: "All done." }] },
      ],
    }),
  );
  assert.ok(line.includes("2 user interrupts"));
  assert.ok(line.includes('2 messages (last parent: "wrap up")'));
  assert.doesNotMatch(line, /last reply:/);
});
