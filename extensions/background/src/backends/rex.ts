/**
 * Rex terminal host. A subagent's pi runs in a detached block of the parent's
 * session: it runs and reports over the channel, but no tab shows it, so Rex
 * raises no activity or notifications for it. `open` places the block in its
 * own tab; the `send_back` action in rex/init.lua detaches it again.
 */

import { execFile } from "node:child_process";
import * as path from "node:path";
import type { TerminalHost } from "./terminal.ts";

const REX_TIMEOUT_MS = 15_000;
const SHELL = "com.superlogical.terminal.shell";

/** Block labels start with this so `send_back` detaches only subagents. Keep in sync with rex/init.lua. */
export const SUBAGENT_LABEL_PREFIX = "sub: ";

/** Subagent tabs carry this prefix, so they read as children of the tab above them. */
export const SUBAGENT_TAB_PREFIX = "╰─ ";

/** Runs `rex` with arguments and resolves with its stdout. */
export type RexRunner = (args: ReadonlyArray<string>) => Promise<string>;

export const execRex: RexRunner = (args) =>
  new Promise((resolve, reject) => {
    const bin = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : "rex";
    execFile(bin, [...args], { timeout: REX_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      reject(new Error(`rex ${args[0]}: ${stderr.trim() || error.message}`));
    });
  });

interface BlockInfo {
  readonly block_id: string;
  readonly placement: string;
  readonly window_id?: string;
}

/** Resolves the Rex session once. Rex sets only REX_BLOCK, so the session is the one that owns that block. */
export function rexSession(
  rex: RexRunner,
  block = process.env.REX_BLOCK,
  fromEnv = process.env.REX_SESSION,
): () => Promise<string> {
  let session: Promise<string> | undefined;
  return () => {
    if (fromEnv) return Promise.resolve(fromEnv);
    session ??= rex(["block", "inspect", block ?? ""]).then((output) => {
      const id = /^session: (\S+)/m.exec(output)?.[1];
      if (!id) throw new Error(`rex block inspect ${block}: no session in output`);
      return id;
    });
    session.catch(() => (session = undefined));
    return session;
  };
}

export function rexHost(
  rex: RexRunner,
  session: () => Promise<string>,
  parentBlockId = process.env.REX_BLOCK,
): TerminalHost {
  const call = async <T>(method: string, args: Readonly<Record<string, unknown>>) =>
    JSON.parse(await rex(["api", "call", "-s", await session(), method, JSON.stringify(args)])) as T;

  const findBlock = async (address: string) =>
    (await call<{ blocks?: ReadonlyArray<BlockInfo> | null }>("session.list_blocks", {})).blocks?.find(
      (block) => block.block_id === address,
    );

  const appClients = () =>
    call<{ clients?: ReadonlyArray<{ client_id: string; info: { kind: string } }> }>("session.list_clients", {}).then(
      (listed) => (listed.clients ?? []).filter((client) => client.info.kind === "app"),
      () => [],
    );

  // Rex.app follows only its own selection. Needs Remote Control on in Rex's settings, so it is best effort.
  const showWindow = async (clients: ReadonlyArray<{ client_id: string }>, windowId: string | undefined) => {
    const sessionId = await session();
    return Promise.all(
      clients.map((client) =>
        rex([
          "-C",
          client.client_id,
          "do",
          "session.select",
          `session_id=${sessionId}`,
          ...(windowId ? [`window_id=${windowId}`] : []),
        ]).catch(() => undefined),
      ),
    );
  };

  // Puts the subagent's tab after its parent's tab and the subagent tabs already there.
  const placeBelowParent = async (windowId: string | undefined) => {
    const parentWindowId = (await findBlock(parentBlockId ?? ""))?.window_id;
    if (!windowId || !parentWindowId || parentWindowId === windowId) return;
    const { windows = [] } = await call<{ windows?: ReadonlyArray<{ window_id: string; label: string }> }>(
      "session.view",
      {},
    );
    const others = windows.filter((window) => window.window_id !== windowId);
    const parentIndex = others.findIndex((window) => window.window_id === parentWindowId);
    if (parentIndex < 0) return;
    const next = others.slice(parentIndex + 1).find((window) => !window.label.startsWith(SUBAGENT_TAB_PREFIX));
    await call("session.move_window", { window_id: windowId, before_window_id: next?.window_id ?? null });
  };

  return {
    start: async ({ title, cwd, env, command }) => {
      // The user may open the child in a tab; its own status reports would then notify like the parent's.
      const childEnv = Object.entries({ ...env, PI_PROGRAM_STATUS: "0" }).map(([key, value]) => `${key}=${value}`);
      const { block_id } = await call<{ block_id?: string }>("session.new_block", {
        flavor: SHELL,
        label: `${SUBAGENT_LABEL_PREFIX}${title}`.slice(0, 128),
        options: { cwd, command: ["env", ...childEnv, ...command] },
      });
      if (!block_id) throw new Error("rex new_block returned no block_id");
      return block_id;
    },
    // A detached block disappears when its program exits.
    isLive: async (address) => {
      try {
        return (await findBlock(address)) !== undefined;
      } catch {
        return false;
      }
    },
    stop: async (address) => {
      await rex(["block", "close", "-s", await session(), address]).catch(() => undefined);
    },
    open: async (address, title) => {
      const clients = appClients();
      const block = await findBlock(address);
      if (!block) throw new Error("The subagent's terminal is gone.");
      let windowId = block.window_id;
      let placeholder: string | undefined;
      if (block.placement === "detached") {
        // A window needs a block of its own, so the child joins a placeholder's window and the placeholder closes.
        const window = await call<{ window_id?: string; block_ids?: ReadonlyArray<string> }>("session.new_window", {
          window_label: `${SUBAGENT_TAB_PREFIX}${title}`.slice(0, 128),
          layout: { block: { flavor: SHELL, label: "opening" } },
        });
        placeholder = window.block_ids?.[0];
        if (!placeholder) throw new Error("rex new_window returned no block");
        await call("session.move_block", { block_id: address, anchor_block_id: placeholder });
        windowId = window.window_id;
        await placeBelowParent(windowId).catch(() => undefined);
      }
      await Promise.all([call("session.focus_block", { block_id: address }), showWindow(await clients, windowId)]);
      if (placeholder) await rex(["block", "close", "-s", await session(), placeholder]);
    },
  };
}

/** Subagents run in Rex blocks when the parent runs in a Rex terminal. */
export function rexBackendAvailable() {
  return Boolean(process.env.REX_BLOCK);
}
