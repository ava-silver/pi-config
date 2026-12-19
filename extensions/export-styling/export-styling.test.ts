import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { PRETTY_EXPORT_JS } from "./client-script.ts";
import { installExportHtmlHook } from "./compat.ts";
import { resolveExportInput, splitCommandArgs } from "./resolve.ts";
import { PRETTY_EXPORT_CSS } from "./styles.ts";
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

test("sidebar starts hidden by default and persists explicit toggles", () => {
  assert.ok(PRETTY_EXPORT_CSS.includes("body:not(.sidebar-open) #sidebar"));

  type KeyEvent = {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    preventDefault: () => void;
    stopImmediatePropagation: () => void;
  };

  const runClientScript = (storage: Map<string, string>) => {
    const bodyClasses = new Set<string>();
    const keyListeners: Array<(e: KeyEvent) => void> = [];
    const attrs = new Map<string, string>();
    const sidebarBtn = {
      textContent: "",
      setAttribute: (name: string, value: string) => attrs.set(name, value),
    };
    const fakeDocument = {
      documentElement: { dataset: {} as Record<string, string> },
      body: {
        classList: {
          toggle: (name: string, force?: boolean) => {
            if (force === undefined) {
              if (bodyClasses.has(name)) bodyClasses.delete(name);
              else bodyClasses.add(name);
            } else if (force) {
              bodyClasses.add(name);
            } else {
              bodyClasses.delete(name);
            }
          },
        },
      },
      activeElement: null,
      getElementById: () => null,
      querySelector: (selector: string) => (selector === '[data-pe-action="toggle-sidebar"]' ? sidebarBtn : null),
      querySelectorAll: () => [],
      addEventListener: (event: string, listener: (e: KeyEvent) => void) => {
        if (event === "keydown") keyListeners.push(listener);
      },
    };
    const fakeStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };

    const run = new Function("document", "localStorage", "setTimeout", PRETTY_EXPORT_JS) as (
      doc: typeof fakeDocument,
      store: typeof fakeStorage,
      timer: () => number,
    ) => void;
    run(fakeDocument, fakeStorage, () => 0);

    const pressS = () => {
      for (const listener of keyListeners) {
        listener({ key: "s", preventDefault: () => {}, stopImmediatePropagation: () => {} });
      }
    };

    return { bodyClasses, sidebarBtn, attrs, pressS };
  };

  // Fresh visit (even if legacy sidebar-collapsed=0 exists) starts hidden without writing storage
  const storage = new Map<string, string>([["pi-pretty-export:sidebar-collapsed", "0"]]);
  const first = runClientScript(storage);
  assert.equal(first.bodyClasses.has("sidebar-open"), false);
  assert.equal(first.sidebarBtn.textContent, "Show sidebar");
  assert.equal(first.attrs.get("aria-pressed"), "false");
  assert.equal(storage.has("pi-pretty-export:sidebar-open"), false);

  // Explicit toggle opens sidebar and persists preference
  first.pressS();
  assert.equal(first.bodyClasses.has("sidebar-open"), true);
  assert.equal(first.sidebarBtn.textContent, "Hide sidebar");
  assert.equal(first.attrs.get("aria-pressed"), "true");
  assert.equal(storage.get("pi-pretty-export:sidebar-open"), "1");

  // Reload honors persisted open state
  const second = runClientScript(storage);
  assert.equal(second.bodyClasses.has("sidebar-open"), true);
  assert.equal(second.sidebarBtn.textContent, "Hide sidebar");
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
