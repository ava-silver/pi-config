import assert from "node:assert/strict";
import test from "node:test";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { hasWebAccessCalls } from "../web-search.ts";

const toolResult = (toolName: string) =>
  ({ type: "message", message: { role: "toolResult", toolName } }) as unknown as SessionEntry;

test("restored fetch_content and get_search_content results require web access to be loaded", () => {
  assert.equal(hasWebAccessCalls([toolResult("bash"), toolResult("fetch_content")]), true);
  assert.equal(hasWebAccessCalls([toolResult("get_search_content")]), true);
});

test("sessions without web access results start without waiting", () => {
  assert.equal(hasWebAccessCalls([]), false);
  assert.equal(hasWebAccessCalls([toolResult("web_search"), toolResult("bash")]), false);
});
