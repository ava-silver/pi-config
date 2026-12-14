import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

type Part = string | false | 0 | null | undefined;

export interface ToolCallView {
  /** The main short identifier, such as a name, an ID, or a short query. */
  primary?: Part;
  /** Short settings the agent chose, such as model, cwd, or limits. They render before the body. */
  details?: readonly Part[];
  /** Long free text, such as a prompt, command, or message. It renders last so truncation cuts it first. */
  body?: Part;
}

const present = (part: Part): part is string => typeof part === "string" && part !== "";

/** One header line (`name primary · detail · detail`), then the body. */
export function toolCall(theme: Theme, name: string, view: ToolCallView = {}): Text {
  const details = (view.details ?? []).filter(present).map((detail) => theme.fg("muted", detail));
  const header = [
    theme.fg("toolTitle", theme.bold(name)),
    ...(present(view.primary) ? [theme.fg("accent", view.primary)] : []),
    ...(details.length > 0 ? [details.join(theme.fg("dim", " · "))] : []),
  ].join(" ");
  return new Text(present(view.body) ? `${header}\n${theme.fg("text", view.body)}` : header, 0, 0);
}
