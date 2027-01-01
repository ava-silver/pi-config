/** All model-facing strings for the subagents tools. */

/** Scoped model summary shown to the parent model when choosing a child model. */
export interface ScopedModelOption {
  readonly id: string;
  readonly inputCost: number;
  readonly outputCost: number;
}

function formatPrice(dollarsPerMillion: number): string {
  if (Number.isInteger(dollarsPerMillion)) return `$${dollarsPerMillion}`;
  return `$${dollarsPerMillion.toFixed(dollarsPerMillion < 0.1 ? 3 : 2)}`;
}

function formatScopedModelOption(option: ScopedModelOption): string {
  if (option.inputCost <= 0 && option.outputCost <= 0) return `"${option.id}"`;
  return `"${option.id}" (${formatPrice(option.inputCost)}/${formatPrice(option.outputCost)})`;
}

/** Describes subagent_spawn, including models curated for the parent session. */
export function buildSubagentSpawnToolDescription(modelOptions: readonly ScopedModelOption[], interactive: boolean) {
  const scopedModels =
    modelOptions.length > 0
      ? ` Scoped models (cheapest first, $/1M in/out): ${modelOptions.map(formatScopedModelOption).join(", ")}.`
      : "";
  const kind = interactive
    ? "an interactive pi agent in its own terminal, which the user can open and talk to directly, with its own context window"
    : "a headless pi agent with its own context window";
  const limits = interactive
    ? "Children cannot orchestrate more agents and cannot see this conversation."
    : "Children cannot orchestrate more agents or ask the user directly, and cannot see this conversation.";
  return (
    `Spawn a background subagent: ${kind}. Spawning starts work in the background and returns an id immediately. You can message the subagent, and wait for, inspect, or cancel it with the wait and background_tasks tools. Its result is delivered automatically when it settles. ${limits} Costly to start; prefer doing small or context-dependent work yourself. Give the child enough context to start; it can ask you through ask_parent for clarification, decisions, or missing context that could improve the result. Max 16 subagents can run at once. OpenCode models ("opencode-go/*", "opencode/*") can cost money: they are omitted from the list below and need user approval when spawned.` +
    scopedModels
  );
}

/** Adds background subagent delegation to the parent model's available-tools prompt. */
export const SUBAGENT_SPAWN_PROMPT_SNIPPET =
  "Spawn a background pi subagent (own context, normal tools) for a self-contained task";

/** Guides the parent model to delegate standalone tasks and avoid unnecessary blocking waits. */
export const SUBAGENT_SPAWN_PROMPT_GUIDELINES = [
  "Spawning a subagent costs a full context spin-up, so do small or tightly coupled tasks yourself. Delegate only when the work is independent of your context and you need parallel work, a smaller context for yourself, or an independent second opinion. Validate returned work before relying on it.",
  "Use subagent_spawn to delegate tasks that can run in the background. Give the child enough context to start, and invite it to ask_parent for clarification, decisions, or missing context that could improve the result.",
  "After subagent_spawn, keep working; results arrive automatically. Use subagent_message, and background_tasks to list, cancel, compact, or remove subagents, whenever needed; call wait with ids when you cannot proceed without the result.",
  "Use subagent_message to steer a subagent or answer its pending question. Use ask_user first only when the answer requires the user's input.",
];

/** Model-facing schema descriptions for subagent_spawn task and execution options. */
export const SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS = {
  prompt:
    "Task prompt for the subagent. Include enough context, file paths, and expected output to start; it can ask_parent for clarification or missing context.",
  name: 'Descriptive 2-5 word name in sentence case that says what the subagent does, like "Fix env var types" or "Review auth middleware". Avoid bare ticket numbers and abbreviations. Shown in listings and the terminal UI.',
  workingDir: "Working directory (default: current working directory)",
  model:
    '"provider/model-id" or bare model id. Pick the lightest model that fits the task instead of reflexively cloning the parent: low-cost/flash models work well for lookups, CI watching, and mechanical edits; mid-tier models for general coding and review; top-tier models for ambiguous design or hard debugging.',
  reasoningEffort:
    "Reasoning effort (pi thinking level). Match the task: low or medium for lookups and routine work, high for coding and review, xhigh/max when deeper reasoning is worth the cost.",
};

/** Builds the subagent_spawn result that tells the parent model how to continue or inspect the child. */
export function buildSubagentSpawnResult(options: { id: string; title: string; modelLabel: string; cwd: string }) {
  return (
    `Spawned subagent ${options.id} "${options.title}" (${options.modelLabel}, ${options.cwd}).\n` +
    `It runs in the background. Its result will be delivered to you when it finishes, ` +
    `or use wait(ids: ["${options.id}"]) to block for it, background_tasks to list or cancel it.`
  );
}

export const SUBAGENT_MESSAGE_TOOL_DESCRIPTION =
  "Send a message to a subagent. If it has a pending question, the message answers it. Otherwise, it steers the current run or reactivates a settled child into a new run. Reactivation keeps the child's on-disk transcript while it remains tracked (up to 64 children per parent session).";

export const SUBAGENT_MESSAGE_PARAMETER_DESCRIPTIONS = {
  id: "Subagent id",
  message: "Answer, context, correction, or additional instruction for the subagent",
};

export function buildSubagentQuestionMessage(options: { id: string; title: string; question: string }) {
  return (
    `Subagent ${options.id} "${options.title}" asks:\n\n${options.question}\n\n` +
    `Reply with subagent_message({ id: "${options.id}", message: "..." }). ` +
    "The subagent is blocked until you reply. If the answer requires the user's input, ask the user first."
  );
}

/** Builds the child completion/failure wrapper injected into the parent model's context. */
export function buildSubagentResultMessage(options: {
  id: string;
  title: string;
  status: "running" | "done" | "error";
  errorText?: string;
  output: string;
}) {
  const verb = options.status === "error" ? "failed" : "finished";
  let text = `Subagent ${options.id} "${options.title}" ${verb}.`;
  if (options.errorText) text += `\nError: ${options.errorText}`;
  text += `\n\n${options.output}`;
  return text;
}

/** Describes the single tool that lists and manages every kind of background task. */
export const BACKGROUND_TASKS_TOOL_DESCRIPTION =
  'List and manage background tasks: subagents (sa-N), background shells (tr-N), and waits (w-N). Actions: "list" shows tasks with status (subagents also show current activity, user interrupts, follow-up message traffic, errors, and pending questions) but no output; results arrive automatically or via wait. "cancel" stops the tasks (a cancelled subagent keeps its partial transcript on disk). "compact" (subagents only) summarizes idle subagents\' context, keeping recent turns, so a later subagent_message re-reads a much smaller context; use it when a finished subagent may be resumed later or the user asks; running subagents are refused, and each compaction costs at least one model call. "remove" (subagents only) stops tracking idle subagents: it closes their sessions (and terminals), drops them from the list, and keeps them from being restored when this session resumes; their session files stay on disk, and removed subagents cannot be messaged again; running subagents and those waiting for an answer are refused.';

export const BACKGROUND_TASKS_PARAMETER_DESCRIPTIONS = {
  action: 'One of "list", "cancel", "compact", "remove".',
  ids: 'Task IDs, e.g. ["sa-1", "tr-2", "w-3"]. Required except for "list".',
  instructions:
    'Only for "compact": optional focus for the summary, such as what the subagent will be asked to do next.',
};
