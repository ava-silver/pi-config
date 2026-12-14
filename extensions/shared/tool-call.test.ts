import assert from "node:assert/strict";
import test from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import { toolCall } from "./tool-call.ts";

const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;

test("puts short settings before the long body", () => {
  const lines = toolCall(theme, "subagent_spawn", {
    primary: "audit",
    details: ["model-x", undefined, false, "high"],
    body: "a very long prompt",
  }).render(80);
  assert.equal(lines[0]?.trim(), "subagent_spawn audit model-x · high");
  assert.equal(lines[1]?.trim(), "a very long prompt");
});

test("renders only the name when nothing is set", () => {
  assert.equal(toolCall(theme, "wait").render(80)[0]?.trim(), "wait");
});
