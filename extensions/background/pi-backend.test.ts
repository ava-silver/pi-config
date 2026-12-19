import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { recordedModel } from "./src/backends/pi.ts";

const sessionFile = (entries: object[]) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-backend-"));
  const file = join(dir, "session.jsonl");
  const header = { type: "session", version: 3, id: "s", timestamp: new Date().toISOString(), cwd: dir };
  writeFileSync(file, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { file, dir };
};
const modelChange = (provider: string, modelId: string) => ({
  type: "model_change",
  id: "m1",
  parentId: null,
  timestamp: new Date().toISOString(),
  provider,
  modelId,
});
const registry = (known: string[]) =>
  ({
    find: (provider: string, id: string) => (known.includes(`${provider}/${id}`) ? { provider, id } : undefined),
  }) as unknown as ModelRegistry;

test("a resumed subagent runs on the model its session recorded, from the parent's registry", () => {
  const { file, dir } = sessionFile([modelChange("spotify", "claude-sonnet-5-5")]);
  assert.deepEqual(recordedModel(registry(["spotify/claude-sonnet-5-5"]), file, dir), {
    provider: "spotify",
    id: "claude-sonnet-5-5",
  });
});

test("a resumed subagent fails instead of falling back to another provider's default model", () => {
  const { file, dir } = sessionFile([modelChange("spotify", "claude-sonnet-5-5")]);
  assert.throws(() => recordedModel(registry([]), file, dir), /Unknown model "spotify\/claude-sonnet-5-5"/);
  const empty = sessionFile([]);
  assert.throws(() => recordedModel(registry([]), empty.file, empty.dir), /records no model/);
});
