import assert from "node:assert/strict";
import test from "node:test";
import { parseJiraTickets, previousWorkdayStart, sessionDigest } from "./standup.ts";

const day = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
const localIso = (local: string) => new Date(local).toISOString();

test("previousWorkdayStart reaches back to Friday on Mondays and weekends", () => {
  assert.equal(previousWorkdayStart(new Date("2026-11-30T09:30:00")), day("2026-11-27")); // Monday
  assert.equal(previousWorkdayStart(new Date("2026-11-29T09:30:00")), day("2026-11-27")); // Sunday
  assert.equal(previousWorkdayStart(new Date("2026-12-01T09:30:00")), day("2026-11-30")); // Tuesday
});

test("sessionDigest keeps my requests and final replies inside the window with day attribution", () => {
  const lines = [
    { type: "session", id: "s", cwd: "/work/repo", timestamp: localIso("2026-11-30T10:00:00") },
    {
      type: "message",
      id: "1",
      parentId: null,
      timestamp: localIso("2026-11-27T10:00:00"),
      message: { role: "user", content: "old ask" },
    },
    {
      type: "message",
      id: "2",
      parentId: "1",
      timestamp: localIso("2026-11-30T10:00:00"),
      message: { role: "user", content: "fix the flake" },
    },
    {
      type: "message",
      id: "3",
      parentId: "2",
      timestamp: localIso("2026-11-30T10:01:00"),
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "checking" },
          { type: "toolCall", name: "bash" },
        ],
      },
    },
    {
      type: "message",
      id: "4",
      parentId: "3",
      timestamp: localIso("2026-11-30T10:02:00"),
      message: { role: "assistant", content: [{ type: "text", text: "Fixed the race." }] },
    },
  ];
  const digest = sessionDigest(lines.map((line) => JSON.stringify(line)).join("\n"), day("2026-11-29"));
  assert.equal(digest, "### Untitled session (/work/repo · Mon, Nov 30)\nme: fix the flake\nagent: Fixed the race.");
  assert.equal(
    sessionDigest(
      lines
        .slice(0, 2)
        .map((line) => JSON.stringify(line))
        .join("\n"),
      day("2026-11-29"),
    ),
    undefined,
  );
});

test("sessionDigest tags user turns with their day when a session spans multiple days", () => {
  const lines = [
    { type: "session", id: "s", cwd: "/work/repo", timestamp: localIso("2026-11-30T10:00:00") },
    {
      type: "message",
      id: "1",
      parentId: null,
      timestamp: localIso("2026-11-30T10:00:00"),
      message: { role: "user", content: "start work" },
    },
    {
      type: "message",
      id: "2",
      parentId: "1",
      timestamp: localIso("2026-12-01T09:00:00"),
      message: { role: "user", content: "finish work" },
    },
  ];
  assert.equal(
    sessionDigest(lines.map((line) => JSON.stringify(line)).join("\n"), day("2026-11-29")),
    "### Untitled session (/work/repo · Mon, Nov 30, Tue, Dec 1)\nme (Mon, Nov 30): start work\nme (Tue, Dec 1): finish work",
  );
});

test("sessionDigest excludes sessions under excluded cwds, subdirectories, and worktrees", () => {
  const rawFor = (cwd: string) =>
    [
      { type: "session", id: "s", cwd, timestamp: localIso("2026-11-30T10:00:00") },
      {
        type: "message",
        id: "1",
        parentId: null,
        timestamp: localIso("2026-11-30T10:00:00"),
        message: { role: "user", content: "tweak config" },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");
  const since = day("2026-11-29");
  const excluded = ["/home/me/.pi/agent", "/home/me/nix-config"];

  assert.equal(sessionDigest(rawFor("/home/me/.pi/agent"), since, excluded), undefined);
  assert.equal(sessionDigest(rawFor("/home/me/.pi/agent/extensions"), since, excluded), undefined);
  assert.equal(sessionDigest(rawFor("/home/me/nix-config"), since, excluded), undefined);
  assert.equal(sessionDigest(rawFor("/home/me/nix-config/modules/home"), since, excluded), undefined);
  assert.equal(sessionDigest(rawFor("/home/me/nix-config.worktrees/feat"), since, excluded), undefined);
  assert.equal(
    sessionDigest(rawFor("/home/me/nix-config-other"), since, excluded),
    "### Untitled session (/home/me/nix-config-other · Mon, Nov 30)\nme: tweak config",
  );
  assert.equal(
    sessionDigest(rawFor("/home/me/dd/dd-source"), since, excluded),
    "### Untitled session (/home/me/dd/dd-source · Mon, Nov 30)\nme: tweak config",
  );
});

test("sessionDigest skips subagent sessions but keeps user sessions that mention parent_agent", () => {
  const rawFor = (content: string) =>
    [
      { type: "session", id: "s", cwd: "/work/repo", timestamp: localIso("2026-11-30T10:00:00") },
      {
        type: "message",
        id: "1",
        parentId: null,
        timestamp: localIso("2026-11-30T10:00:00"),
        message: { role: "user", content },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");
  const since = day("2026-11-29");

  assert.equal(sessionDigest(rawFor("<parent_agent>\nrun the review\n</parent_agent>"), since), undefined);
  assert.equal(
    sessionDigest(rawFor("filter out <parent_agent> sessions"), since),
    "### Untitled session (/work/repo · Mon, Nov 30)\nme: filter out <parent_agent> sessions",
  );
});

test("parseJiraTickets extracts valid tickets and ignores malformed output", () => {
  assert.deepEqual(
    parseJiraTickets(
      JSON.stringify([
        { key: "SVLS-10268", fields: { summary: "Short-lived Vercel credentials" } },
        { key: "SVLS-1", fields: {} },
        { fields: { summary: "missing key" } },
        null,
      ]),
    ),
    [{ key: "SVLS-10268", summary: "Short-lived Vercel credentials" }],
  );
  assert.deepEqual(parseJiraTickets("not json"), []);
  assert.deepEqual(parseJiraTickets("{}"), []);
});
