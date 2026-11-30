/** herdr-core (`hc`) terminal host. */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { makeTerminalBackend, type TerminalHost } from "./terminal.ts";

const HC_TIMEOUT_MS = 15_000;

/** Runs `hc` with arguments and resolves with its stdout. */
export type HcRunner = (args: ReadonlyArray<string>) => Promise<string>;

export const execHc: HcRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile("hc", [...args], { timeout: HC_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      let message = stderr.trim() || error.message;
      let kind: string | undefined;
      try {
        const parsed = (JSON.parse(message) as { error?: { message?: string; kind?: string } }).error;
        message = parsed?.message ?? message;
        kind = parsed?.kind;
      } catch {}
      reject(Object.assign(new Error(`hc ${args[0]}: ${message}`), { kind }));
    });
  });

/** hc names: 1-32 of a-z 0-9 - _, unique among live terminals. A suffix is added only after a collision. */
function terminalName(title: string, unique: boolean) {
  const slug = (max: number) =>
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max)
      .replace(/-+$/, "") || "subagent";
  return unique ? `${slug(27)}-${randomBytes(2).toString("hex")}` : slug(32);
}

function parseAddress(stdout: string) {
  const address = (JSON.parse(stdout) as { address?: unknown }).address;
  if (typeof address !== "string" || !address) throw new Error(`hc run returned no address: ${stdout.slice(0, 200)}`);
  return address;
}

/** Terminals started from the parent's terminal, so Herdr lists them under the parent. */
export function hcHost(hc: HcRunner): TerminalHost {
  return {
    start: async ({ title, cwd, env, command }) => {
      const run = (unique: boolean) =>
        hc([
          "run",
          "--bg",
          "--json",
          // Exits are detected over the channel; hc notes would be typed into the
          // parent's prompt, or into its shell once the parent pi has exited.
          "--no-notify",
          "--name",
          terminalName(title, unique),
          "--cwd",
          cwd,
          "--",
          "env",
          ...Object.entries(env).map(([key, value]) => `${key}=${value}`),
          ...command,
        ]);
      return parseAddress(
        await run(false).catch((error: { kind?: string }) => {
          if (error.kind === "name_taken") return run(true);
          throw error;
        }),
      );
    },
    isLive: async (address) => {
      try {
        return (JSON.parse(await hc(["get", address, "--json"])) as { state?: unknown }).state === "live";
      } catch {
        return false;
      }
    },
    stop: async (address) => {
      await hc(["kill", address]).catch(() => undefined);
      await hc(["rm", address]).catch(() => undefined);
    },
  };
}

export function makeHcBackend(options: { readonly hc: HcRunner; readonly piCommand: ReadonlyArray<string> }) {
  return makeTerminalBackend({ host: hcHost(options.hc), piCommand: options.piCommand });
}

/** Subagents run in herdr-core terminals when the parent runs in one. */
export function hcBackendAvailable() {
  return Boolean(process.env.HC_TERMINAL_ID);
}
