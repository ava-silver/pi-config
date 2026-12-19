/**
 * `background_tasks` tool: list, cancel, compact, and remove background tasks
 * of every kind (subagents, shells, waits) through the shared task registry.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { toolCall } from "../shared/tool-call.ts";
import { BACKGROUND_TASKS_PARAMETER_DESCRIPTIONS, BACKGROUND_TASKS_TOOL_DESCRIPTION } from "./src/prompt.ts";
import type { BackgroundTasks, TaskGroup } from "./src/tasks.ts";

type TaskAction = "list" | "cancel" | "compact" | "remove";
const TASK_ACTIONS: TaskAction[] = ["list", "cancel", "compact", "remove"];

/** Compact and remove apply only to subagents; reject other kinds before changing anything. */
function requireSupport(groups: TaskGroup[], action: "compact" | "remove") {
  const unsupported = groups.filter((group) => !group.kind[action]);
  if (unsupported.length > 0)
    throw new Error(
      `Cannot ${action} ${unsupported.flatMap((group) => group.ids).join(", ")}: ${action} applies only to subagents (sa-N). Use action "cancel" to stop other tasks.`,
    );
}

async function runAction(
  tasks: BackgroundTasks,
  params: { action: TaskAction; ids?: string[] | undefined; instructions?: string | undefined },
  signal: AbortSignal | undefined,
): Promise<string> {
  if (params.action === "list") {
    const lines = tasks.list();
    return lines.length === 0 ? "No background tasks." : lines.join("\n");
  }
  if (params.action === "cancel") {
    // Cancel what is still running even when other ids already finished or were removed.
    const { groups, unknown } = tasks.partition(params.ids ?? []);
    if (groups.length === 0) tasks.group(unknown);
    const reports = (await Promise.all(groups.map((group) => group.kind.cancel(group.ids)))).flat();
    return [...reports, ...unknown.map((id) => `${id} is not a running task (already finished or removed).`)].join(
      "\n",
    );
  }
  const groups = tasks.group(params.ids ?? []);
  const { action } = params;
  requireSupport(groups, action);
  const instructions = params.instructions?.trim() || undefined;
  const reports = await Promise.all(
    groups.map(
      (group) =>
        (action === "compact"
          ? group.kind.compact?.(group.ids, instructions, signal)
          : group.kind.remove?.(group.ids)) ?? Promise.resolve(""),
    ),
  );
  return reports.join("\n");
}

export function setupTasks(pi: ExtensionAPI, tasks: BackgroundTasks) {
  pi.registerTool({
    name: "background_tasks",
    label: "Background Tasks",
    description: BACKGROUND_TASKS_TOOL_DESCRIPTION,
    promptSnippet: "List, cancel, compact, or remove background subagents, shells, and waits",
    parameters: Type.Object({
      action: Type.Unsafe<TaskAction>({
        type: "string",
        enum: TASK_ACTIONS,
        description: BACKGROUND_TASKS_PARAMETER_DESCRIPTIONS.action,
      }),
      ids: Type.Optional(
        Type.Array(Type.String(), { maxItems: 64, description: BACKGROUND_TASKS_PARAMETER_DESCRIPTIONS.ids }),
      ),
      instructions: Type.Optional(Type.String({ description: BACKGROUND_TASKS_PARAMETER_DESCRIPTIONS.instructions })),
    }),
    renderCall(args, theme) {
      return toolCall(theme, "background_tasks", {
        primary: args.action,
        details: [args.ids?.join(" ")],
        body: args.instructions,
      });
    },
    async execute(_toolCallId, params, signal) {
      const text = await runAction(tasks, params, signal);
      return { content: [{ type: "text", text }], details: { action: params.action, ids: params.ids } };
    },
  });
}
