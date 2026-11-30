import { readFile, writeFile } from "node:fs/promises";
import { PRETTY_EXPORT_JS } from "./client-script.ts";
import { PRETTY_EXPORT_CSS } from "./styles.ts";

export const STYLE_TAG_ID = "pi-pretty-export-css";
export const SCRIPT_TAG_ID = "pi-pretty-export-js";

const EXISTING_STYLE = new RegExp(`\\n?\\s*<style id="${STYLE_TAG_ID}">[\\s\\S]*?<\\/style>`, "g");
const EXISTING_SCRIPT = new RegExp(`\\n?\\s*<script id="${SCRIPT_TAG_ID}">[\\s\\S]*?<\\/script>`, "g");

function escapeClosingTag(content: string, tagName: string): string {
  return content.replace(new RegExp(`</${tagName}`, "gi"), `<\\/${tagName}`);
}

function insertBeforeLast(haystack: string, needle: string, insertion: string): string {
  const index = haystack.lastIndexOf(needle);
  if (index === -1) return haystack;
  return `${haystack.slice(0, index)}${insertion}\n${haystack.slice(index)}`;
}

/**
 * Injects pretty styling and compact tool-collapsing behavior into a Pi HTML session export.
 * Idempotent: re-running replaces any previously injected tags. Non-Pi HTML is returned unchanged.
 */
export function enhanceExportHtml(html: string): string {
  if (!html.includes('id="session-data"') || !html.includes("</head>") || !html.includes("</body>")) {
    return html;
  }

  const cleaned = html.replace(EXISTING_STYLE, "").replace(EXISTING_SCRIPT, "");
  const styleBlock = `  <style id="${STYLE_TAG_ID}">\n${escapeClosingTag(PRETTY_EXPORT_CSS, "style")}\n  </style>`;
  const scriptBlock = `  <script id="${SCRIPT_TAG_ID}">\n${escapeClosingTag(PRETTY_EXPORT_JS, "script")}\n  </script>`;

  const withStyle = insertBeforeLast(cleaned, "</head>", styleBlock);
  return insertBeforeLast(withStyle, "</body>", scriptBlock);
}

/** Reads an exported HTML file, enhances it, and writes it to `outputPath` (defaults to in-place). */
export async function enhanceExportHtmlFile(inputPath: string, outputPath: string = inputPath): Promise<string> {
  const original = await readFile(inputPath, "utf8");
  const enhanced = enhanceExportHtml(original);
  await writeFile(outputPath, enhanced, "utf8");
  return outputPath;
}
