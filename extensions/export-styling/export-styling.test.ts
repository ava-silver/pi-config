import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { PRETTY_EXPORT_JS } from "./client-script.ts";
import { installExportHtmlHook } from "./compat.ts";
import { resolveExportInput, splitCommandArgs } from "./resolve.ts";
import { enhanceExportHtml, enhanceExportHtmlFile, SCRIPT_TAG_ID, STYLE_TAG_ID } from "./transform.ts";

const SAMPLE_PI_HTML = [
  "<!DOCTYPE html>",
  '<html lang="en">',
  "<head>",
  "  <style>body { color: #fff; }</style>",
  "</head>",
  "<body>",
  '  <script id="session-data" type="application/json">e30=</script>',
  "  <script>console.log('pi');</script>",
  "</body>",
  "</html>",
].join("\n");

test("enhanceExportHtml injects style and script idempotently", () => {
  const once = enhanceExportHtml(SAMPLE_PI_HTML);
  assert.ok(once.includes(`<style id="${STYLE_TAG_ID}">`));
  assert.ok(once.includes(`<script id="${SCRIPT_TAG_ID}">`));
  assert.ok(once.indexOf(`<style id="${STYLE_TAG_ID}">`) < once.lastIndexOf("</head>"));
  assert.ok(once.indexOf(`<script id="${SCRIPT_TAG_ID}">`) < once.lastIndexOf("</body>"));

  const twice = enhanceExportHtml(once);
  assert.equal(twice, once);
});

test("enhanceExportHtml leaves non-Pi HTML untouched", () => {
  const plain = "<html><head></head><body><p>hello</p></body></html>";
  assert.equal(enhanceExportHtml(plain), plain);
});

test("client script parses cleanly as valid JavaScript", () => {
  assert.doesNotThrow(() => new Function(PRETTY_EXPORT_JS));
});

test("installExportHtmlHook wraps and restores AgentSession.prototype.exportToHtml", async () => {
  const root = mkdtempSync(join(tmpdir(), "export-styling-hook-"));
  const outFile = join(root, "session.html");
  const original = AgentSession.prototype.exportToHtml;
  const stub: typeof original = async function () {
    writeFileSync(outFile, SAMPLE_PI_HTML, "utf8");
    return outFile;
  };
  AgentSession.prototype.exportToHtml = stub;

  try {
    const uninstall = installExportHtmlHook();
    try {
      const fakeSession = Object.create(AgentSession.prototype) as AgentSession;
      const written = await fakeSession.exportToHtml(outFile);
      assert.equal(written, outFile);
      const html = readFileSync(outFile, "utf8");
      assert.ok(html.includes(`<style id="${STYLE_TAG_ID}">`));
      assert.ok(html.includes(`<script id="${SCRIPT_TAG_ID}">`));
    } finally {
      uninstall();
    }
    assert.equal(AgentSession.prototype.exportToHtml, stub);
  } finally {
    AgentSession.prototype.exportToHtml = original;
    rmSync(root, { recursive: true, force: true });
  }
});

test("enhanceExportHtmlFile and resolveExportInput handle html, jsonl, and session IDs", async () => {
  const root = mkdtempSync(join(tmpdir(), "export-styling-resolve-"));
  try {
    const sessionsDir = join(root, "sessions", "--tmp--");
    mkdirSync(sessionsDir, { recursive: true });
    const sessionFile = join(sessionsDir, "2026-11-24T19-46-08-208Z_01a20f18-1cd0.jsonl");
    writeFileSync(sessionFile, '{"type":"session","id":"01a20f18-1cd0"}\n');

    const htmlFile = join(root, "existing.html");
    writeFileSync(htmlFile, SAMPLE_PI_HTML, "utf8");

    const htmlPlan = await resolveExportInput(htmlFile, undefined, root, join(root, "sessions"));
    assert.deepEqual(htmlPlan, { kind: "html", path: htmlFile, outputPath: htmlFile });

    const idPlan = await resolveExportInput("01a20f18", "out.html", root, join(root, "sessions"));
    assert.deepEqual(idPlan, { kind: "jsonl", path: sessionFile, outputPath: join(root, "out.html") });

    await enhanceExportHtmlFile(htmlFile);
    assert.ok(readFileSync(htmlFile, "utf8").includes(STYLE_TAG_ID));

    assert.deepEqual(splitCommandArgs('01a20f18 "my export.html"'), ["01a20f18", "my export.html"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
