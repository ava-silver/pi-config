import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type ExportInput =
  | { kind: "html"; path: string; outputPath: string }
  | { kind: "jsonl"; path: string; outputPath: string };

/** Splits command arguments respecting simple single/double quotes. */
export function splitCommandArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (const ch of input.trim()) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

/** Finds a session `.jsonl` file matching an exact session ID or unique prefix under `sessionsRoot`. */
export async function findSessionJsonl(
  sessionIdPrefix: string,
  sessionsRoot: string = join(getAgentDir(), "sessions"),
): Promise<string | undefined> {
  const dirs = await readdir(sessionsRoot).catch(() => []);
  const matches: string[] = [];
  for (const dir of dirs) {
    const files = await readdir(join(sessionsRoot, dir)).catch(() => []);
    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue;
      const id = file.slice(file.indexOf("_") + 1, -".jsonl".length);
      if (id === sessionIdPrefix) return join(sessionsRoot, dir, file);
      if (id.startsWith(sessionIdPrefix)) matches.push(join(sessionsRoot, dir, file));
    }
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Session prefix "${sessionIdPrefix}" matched ${matches.length} sessions; use a longer prefix.`);
  }
  return undefined;
}

/** Resolves a `.html` path, `.jsonl` path, or session ID prefix into an export plan. */
export async function resolveExportInput(
  target: string,
  outputArg: string | undefined,
  cwd: string,
  sessionsRoot?: string,
): Promise<ExportInput> {
  const expanded = target.startsWith("~/") ? join(process.env.HOME ?? "", target.slice(2)) : target;
  const resolvedPath = resolve(cwd, expanded);

  if (resolvedPath.endsWith(".html") && existsSync(resolvedPath)) {
    const outputPath = outputArg ? resolve(cwd, outputArg) : resolvedPath;
    return { kind: "html", path: resolvedPath, outputPath };
  }

  const jsonlPath = existsSync(resolvedPath) ? resolvedPath : await findSessionJsonl(target, sessionsRoot);
  if (!jsonlPath) {
    throw new Error(`Could not find file or session matching "${target}".`);
  }

  const defaultName = `pi-session-${basename(jsonlPath, ".jsonl")}.html`;
  const outputPath = outputArg ? resolve(cwd, outputArg) : resolve(cwd, defaultName);
  return { kind: "jsonl", path: jsonlPath, outputPath };
}
