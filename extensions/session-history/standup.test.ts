import assert from "node:assert/strict";
import test from "node:test";
import { previousWorkdayStart, sessionDigest } from "./standup.ts";

const day = (iso: string) => new Date(`${iso}T00:00:00`).getTime();

test("previousWorkdayStart reaches back to Friday on Mondays and weekends", () => {
  assert.equal(previousWorkdayStart(new Date("2026-11-30T09:30:00")), day("2026-11-27")); // Monday
  assert.equal(previousWorkdayStart(new Date("2026-11-29T09:30:00")), day("2026-11-27")); // Sunday
  assert.equal(previousWorkdayStart(new Date("2026-12-01T09:30:00")), day("2026-11-30")); // Tuesday
});

test("sessionDigest keeps my requests and final replies inside the window", () => {
  const lines = [
    { type: "session", id: "s", cwd: "/work/repo", timestamp: "2026-11-30T10:00:00Z" },
    {
      type: "message",
      id: "1",
      parentId: null,
      timestamp: "2026-11-27T10:00:00Z",
      message: { role: "user", content: "old ask" },
    },
    {
      type: "message",
      id: "2",
      parentId: "1",
      timestamp: "2026-11-30T10:00:00Z",
      message: { role: "user", content: "fix the flake" },
    },
    {
      type: "message",
      id: "3",
      parentId: "2",
      timestamp: "2026-11-30T10:01:00Z",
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
      timestamp: "2026-11-30T10:02:00Z",
      message: { role: "assistant", content: [{ type: "text", text: "Fixed the race." }] },
    },
  ];
  const digest = sessionDigest(
    lines.map((line) => JSON.stringify(line)).join("\n"),
    Date.parse("2026-11-29T00:00:00Z"),
  );
  assert.equal(digest, "### Untitled session (/work/repo)\nme: fix the flake\nagent: Fixed the race.");
  assert.equal(
    sessionDigest(
      lines
        .slice(0, 2)
        .map((line) => JSON.stringify(line))
        .join("\n"),
      Date.parse("2026-11-29T00:00:00Z"),
    ),
    undefined,
  );
});
