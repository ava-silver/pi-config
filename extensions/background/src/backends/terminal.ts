/**
 * Terminal backend: each subagent is an interactive pi in its own terminal,
 * hosted by Rex (./rex.ts). The child reports over
 * a file channel (see ../channel.ts and ../child.ts); the host only starts,
 * checks, and stops the terminal.
 *
 * - spawn writes the prompt to the inbox, then starts the terminal;
 * - send/answer/interrupt/compact append commands to the inbox;
 * - a send or compact after the child's pi exited (or after restore) starts
 *   a new terminal on the same session file;
 * - close() kills and removes the terminal.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { resolveChildModel } from "../../../shared/child-session.ts";
import { sessionCost } from "../../../shared/session-cost.ts";
import {
  appendLine,
  CHANNEL_ENV,
  channelPaths,
  type CompactionReply,
  isCompactionReply,
  isSubagentEvent,
  type ParentCommand,
  tailJsonl,
} from "../channel.ts";
import type {
  CompactionOutcome,
  EventSink,
  SpawnTask,
  SubagentEvent,
  SubagentMeta,
  SubagentSession,
} from "../domain.ts";
import { once } from "../domain.ts";
import { boundedError, replayTranscript } from "./pi-events.ts";

const LIVENESS_MS = 3_000;
const INTERRUPT_WAIT_MS = 4_000;
const COMPACT_TIMEOUT_MS = 10 * 60_000;
const RESUME_TEXT = "Your terminal closed mid-turn. Continue where you left off.";

/** What a terminal needs to start: a program with extra environment, in a directory. */
export interface TerminalSpec {
  readonly title: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly command: ReadonlyArray<string>;
}

/** Where subagent terminals live. An address names one terminal for its lifetime. */
export interface TerminalHost {
  start(spec: TerminalSpec): Promise<string>;
  isLive(address: string): Promise<boolean>;
  /** Ends the terminal and removes it. */
  stop(address: string): Promise<void>;
  /** Shows the terminal to the user. */
  open?(address: string, title: string): Promise<void>;
}

export interface TerminalBackendOptions {
  readonly host: TerminalHost;
  /** Command that starts pi, before its arguments. */
  readonly piCommand: ReadonlyArray<string>;
}

interface TerminalState {
  closed: boolean;
  /** A run was requested or started and has not settled or paused. */
  active: boolean;
  /** The user interrupted an active run in the child terminal and it has not resumed or settled. */
  paused: boolean;
  /** The current terminal's pi reported a run start. */
  runStarted: boolean;
  address: string | undefined;
  dir: string | undefined;
  stopTail: (() => void) | undefined;
  sessionFile: string | undefined;
  meta: SubagentMeta;
  settleWaiters: Array<() => void>;
  compactions: Map<string, (reply: CompactionReply) => void>;
  launching: Promise<void> | undefined;
}

function piCommandArgs(
  task: SpawnTask,
  sessionFile: string | undefined,
  model: { readonly provider: string; readonly id: string } | undefined,
  thinking: string | undefined,
): string[] {
  return [
    ...(sessionFile
      ? ["--session", sessionFile]
      : [
          "--name",
          task.title,
          ...(model ? ["--model", `${model.provider}/${model.id}`] : []),
          ...(thinking ? ["--thinking", thinking] : []),
        ]),
    task.parent.projectTrusted ? "--approve" : "--no-approve",
  ];
}

function boundedFailure(error: unknown) {
  return new Error(boundedError(error), { cause: error });
}

function withBoundedFailure<A extends unknown[], R>(run: (...args: A) => Promise<R>) {
  return async (...args: A) => {
    try {
      return await run(...args);
    } catch (error) {
      throw boundedFailure(error);
    }
  };
}

async function compactTerminalSession(
  state: TerminalState,
  host: TerminalHost,
  command: (value: ParentCommand) => void,
  launch: (first: ParentCommand) => Promise<void>,
  instructions: string | undefined,
): Promise<CompactionOutcome> {
  if (state.closed) throw new Error("Subagent session is closed.");
  const id = randomBytes(4).toString("hex");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const replied = new Promise<CompactionReply>((resolve) => {
    state.compactions.set(id, resolve);
    timer = setTimeout(
      () => resolve({ type: "compacted", id, errorText: "Compaction timed out." }),
      COMPACT_TIMEOUT_MS,
    );
  });
  const value: ParentCommand = { type: "compact", id, ...(instructions === undefined ? {} : { instructions }) };
  try {
    const live = state.address ? await host.isLive(state.address) : false;
    if (state.closed) throw new Error("Subagent session is closed.");
    if (live) command(value);
    else if (state.sessionFile) await launch(value);
    else throw new Error("The subagent's session file is unknown.");
    const reply = await replied;
    if (reply.errorText !== undefined || reply.tokensBefore === undefined)
      throw new Error(reply.errorText ?? "Compaction failed.");
    return {
      tokensBefore: reply.tokensBefore,
      ...(reply.estimatedTokensAfter === undefined ? {} : { estimatedTokensAfter: reply.estimatedTokensAfter }),
    };
  } finally {
    clearTimeout(timer);
    state.compactions.delete(id);
  }
}

async function interruptTerminalSession(
  state: TerminalState,
  host: TerminalHost,
  command: (value: ParentCommand) => void,
  exited: () => void,
) {
  if ((!state.active && !state.paused) || state.closed) return;
  if (!state.address || !(await host.isLive(state.address))) return exited();
  if (state.closed) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiter: (() => void) | undefined;
  const settled = new Promise<void>((resolve) => {
    waiter = resolve;
    state.settleWaiters.push(resolve);
    timer = setTimeout(resolve, INTERRUPT_WAIT_MS);
  });
  try {
    command({ type: "interrupt" });
    await settled;
  } finally {
    clearTimeout(timer);
    if (waiter) {
      const index = state.settleWaiters.indexOf(waiter);
      if (index >= 0) state.settleWaiters.splice(index, 1);
    }
  }
}

async function makeTerminalSession(
  options: TerminalBackendOptions,
  task: SpawnTask,
  onEvent: EventSink,
  sessionFilePath?: string,
): Promise<SubagentSession> {
  const { host } = options;
  let model: ReturnType<typeof resolveChildModel> | undefined;
  try {
    model =
      sessionFilePath || !task.parent.modelRegistry
        ? undefined
        : resolveChildModel(task.parent.modelRegistry, task.model, task.parent.inheritedModel);
  } catch (error) {
    throw boundedFailure(error);
  }
  const thinking = sessionFilePath ? undefined : (task.reasoningEffort ?? task.parent.inheritedThinkingLevel);
  const state: TerminalState = {
    closed: false,
    active: false,
    paused: false,
    runStarted: false,
    address: undefined,
    dir: undefined,
    stopTail: undefined,
    sessionFile: sessionFilePath,
    meta: {
      ...(model ? { modelLabel: `${model.provider}/${model.id}` } : {}),
      ...(model?.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(sessionFilePath === undefined ? {} : { sessionFilePath }),
    },
    settleWaiters: [],
    compactions: new Map(),
    launching: undefined,
  };

  const emit = (event: SubagentEvent) => {
    if (state.closed) return;
    if (event._tag === "RunStarted") {
      state.active = true;
      state.paused = false;
      state.runStarted = true;
    }
    if (event._tag === "RunPaused") {
      state.active = false;
      state.paused = true;
    }
    if (event._tag === "RunSettled") {
      state.active = false;
      state.paused = false;
      for (const waiter of state.settleWaiters.splice(0)) waiter();
    }
    if (event._tag === "MetaChanged") {
      state.meta = { ...state.meta, ...event.meta };
      if (event.meta.sessionFilePath) state.sessionFile = event.meta.sessionFilePath;
    }
    onEvent(event);
  };
  const exited = () => {
    state.address = undefined;
    if (state.active || state.paused)
      emit({ _tag: "RunSettled", outcome: { _tag: "Failed", errorText: "The subagent's pi exited." } });
  };
  const removeChannel = () => {
    state.stopTail?.();
    state.stopTail = undefined;
    if (state.dir) fs.rmSync(state.dir, { recursive: true, force: true });
    state.dir = undefined;
  };
  const command = (value: ParentCommand) => {
    if (!state.dir) throw new Error("The subagent has no channel.");
    appendLine(channelPaths(state.dir).inbox, value);
  };

  /** Start a terminal whose pi handles `first` first. Serialized so concurrent restarts never orphan a terminal. */
  const launch = (first: ParentCommand) => {
    const prev = state.launching;
    const run = (async () => {
      await prev?.catch(() => {});
      if (state.closed) throw new Error("Subagent session is closed.");
      if (state.address && (await host.isLive(state.address))) {
        if (state.closed) throw new Error("Subagent session is closed.");
        if (first.type === "send") {
          state.active = true;
          state.paused = false;
        }
        command(first);
        return;
      }
      removeChannel();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-"));
      state.dir = dir;
      const paths = channelPaths(dir);
      fs.writeFileSync(paths.parentPid, String(process.pid), { mode: 0o600 });
      appendLine(paths.inbox, first);
      state.stopTail = tailJsonl(paths.events, (value) => {
        if (isCompactionReply(value)) state.compactions.get(value.id)?.(value);
        else if (isSubagentEvent(value)) emit(value);
      });
      const piArgs = piCommandArgs(task, state.sessionFile, model, thinking);
      state.active = first.type === "send";
      state.paused = false;
      state.runStarted = false;
      try {
        const address = await host.start({
          title: task.title,
          cwd: task.cwd,
          env: { [CHANNEL_ENV]: dir },
          command: [...options.piCommand, ...piArgs],
        });
        if (state.closed) {
          removeChannel();
          await host.stop(address).catch(() => {});
          throw new Error("Subagent session is closed.");
        }
        state.address = address;
      } catch (error) {
        state.active = false;
        removeChannel();
        throw error;
      }
    })();
    state.launching = run;
    void run
      .finally(() => {
        if (state.launching === run) state.launching = undefined;
      })
      .catch(() => {});
    return run;
  };

  // Rex's tab close button kills the pi with no hook to detach it, so a run cut off
  // after it started continues in a new terminal. Requiring a run start avoids a
  // restart loop when the new pi dies at startup.
  const lost = () => {
    if (state.closed || !state.runStarted || !state.sessionFile) return exited();
    state.address = undefined;
    launch({ type: "send", text: RESUME_TEXT }).catch((error: unknown) =>
      emit({ _tag: "RunSettled", outcome: { _tag: "Failed", errorText: boundedError(error) } }),
    );
  };

  const liveness = setInterval(() => {
    const address = state.address;
    if (!address || (!state.active && !state.paused)) return;
    host
      .isLive(address)
      .then((live) => {
        if (!live && state.address === address) {
          if (state.active) lost();
          else exited();
        }
      })
      .catch(() => {});
  }, LIVENESS_MS);

  const close = once(async () => {
    clearInterval(liveness);
    const address = state.address;
    const launching = state.launching;
    state.closed = true;
    for (const waiter of state.settleWaiters.splice(0)) waiter();
    for (const [id, resolve] of state.compactions)
      resolve({ type: "compacted", id, errorText: "Subagent session is closed." });
    removeChannel();
    if (address) await host.stop(address);
    if (launching) await launching.catch(() => {});
  });

  try {
    if (sessionFilePath) {
      const manager = SessionManager.open(sessionFilePath, undefined, task.cwd);
      replayTranscript(manager.buildSessionContext().messages, emit);
      emit({ _tag: "UsageChanged", cost: sessionCost(manager.getEntries()) });
    } else {
      await launch({ type: "send", text: task.prompt });
    }
  } catch (error) {
    await close().catch(() => {});
    throw boundedFailure(error);
  }

  const open = async () => {
    if (state.closed) throw new Error("Subagent session is closed.");
    const live = state.address ? await host.isLive(state.address) : false;
    if (state.closed) throw new Error("Subagent session is closed.");
    if (!live) {
      if (!state.sessionFile) throw new Error("The subagent's session file is unknown.");
      // An interrupt with no run to stop starts the pi without giving it work.
      await launch({ type: "interrupt" });
    }
    if (!state.closed && state.address) await host.open?.(state.address, task.title);
  };

  return {
    meta: () => state.meta,
    send: withBoundedFailure(async (text: string) => {
      if (state.closed) throw new Error("Subagent session is closed.");
      const live = state.address ? state.active || (await host.isLive(state.address)) : false;
      if (state.closed) throw new Error("Subagent session is closed.");
      if (live) {
        state.active = true;
        state.paused = false;
        command({ type: "send", text });
        return;
      }
      if (!state.sessionFile) throw new Error("The subagent's session file is unknown.");
      await launch({ type: "send", text });
    }),
    compact: withBoundedFailure((instructions?: string) =>
      compactTerminalSession(state, host, command, launch, instructions),
    ),
    answer: withBoundedFailure((questionId: string, text: string) =>
      Promise.resolve(command({ type: "answer", questionId, text })),
    ),
    interrupt: () => interruptTerminalSession(state, host, command, exited).catch(() => {}),
    ...(host.open === undefined ? {} : { open: withBoundedFailure(open) }),
    close,
  };
}

export function makeTerminalBackend(options: TerminalBackendOptions) {
  return {
    spawn: (task: SpawnTask, onEvent: EventSink) => makeTerminalSession(options, task, onEvent),
    resume: (task: SpawnTask, sessionFilePath: string, onEvent: EventSink) =>
      makeTerminalSession(options, task, onEvent, sessionFilePath),
  };
}
