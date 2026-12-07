# Pi extensions

| Extension               | Description                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents-md.ts`          | Loads local and subdirectory `AGENTS.md` instructions into agent context.                                                                                                                                                                                                                                                         |
| `ask-user/`             | Lets the agent ask you a multiple-choice question in the TUI.                                                                                                                                                                                                                                                                     |
| `update.ts`             | `/update`: auto-formats, syncs `node_modules` and pre-flight checks, upgrades packages and the global pi install, post-checks, smoke-tests (writes a token to a temp file and asks Pi to read it back via `--print --no-session`). Runs entirely in the background; notifies via footer on success, routes failures to the agent. |
| `background/`           | Runs subagents and shell commands in the background.                                                                                                                                                                                                                                                                              |
| `caffeinate.ts`         | Keeps the display awake while the agent runs (`caffeinate` on macOS, `systemd-inhibit` on Linux).                                                                                                                                                                                                                                 |
| `command-blocker.ts`    | Blocks configured commands (e.g. `bazel`, `bzl`) via TS rules.                                                                                                                                                                                                                                                                    |
| `web-search/`           | Provides a compact wrapper around configured web search.                                                                                                                                                                                                                                                                          |
| `continue.ts`           | Adds `Ctrl+N` to send or queue `continue`.                                                                                                                                                                                                                                                                                        |
| `custom-header.ts`      | Renders a custom Pi startup header.                                                                                                                                                                                                                                                                                               |
| `emphasis.ts`           | Renders `[[Word]]` pills, label icons, and colored bold/tree/status glyphs in assistant replies.                                                                                                                                                                                                                                  |
| `export-styling/`       | Styles exported and shared HTML sessions with a readable Catppuccin theme, collapsed 1-line tool rows, collapsible subagent/system cards, and `/export-session` for past sessions.                                                                                                                                                |
| `key-handlers.ts`       | Adds editor shortcuts for undoing deletes, copying prompts, and escalating cancellation.                                                                                                                                                                                                                                          |
| `output-compaction.ts`  | Compacts completed tool output in the TUI.                                                                                                                                                                                                                                                                                        |
| `phone-notify.ts`       | Sends an Android notification through Termux:API when a run finishes, fails, or waits on you.                                                                                                                                                                                                                                     |
| `powerline.ts`          | Replaces the default footer with a Powerline-style status bar.                                                                                                                                                                                                                                                                    |
| `pr-feedback.ts`        | Fetches pull request feedback and asks the agent to assess it.                                                                                                                                                                                                                                                                    |
| `repository-context.ts` | Adds cached GitHub repository and GitHub Actions or GitLab CI metadata to the prompt.                                                                                                                                                                                                                                             |
| `ui-performance.ts`     | Records event-loop stalls of at least one second to `~/.pi/agent/ui-blocking.jsonl`.                                                                                                                                                                                                                                              |

| `session-secret-redaction/` | Redacts detected secrets from Pi session files. |
| `session-history/` | `session_search` and `session_read`: search past sessions (current repo and its worktrees, last 60 days by default) and read them as markdown transcripts. `/standup [since]`: summarizes your `~/dd` git commits and Pi sessions since the previous workday with DeepSeek Flash. |
| `shell.ts` | Runs shell commands with zsh aliases and escalating cancellation. |
| `skill-anywhere.ts` | Enables skill autocomplete and invocation anywhere in a prompt. |
| `slack-mcp/` | Searches Slack, reads channels, threads, and files, and creates message drafts. |
| `spend.ts` | Records session costs and shows spend graphs. |
| `wait.ts` | `wait`: waits for a delay or polls a shell command until it exits 0 or its output matches a regex, without model turns. A steering message ends the wait early. The first long `sleep` in a bash call each session gets a tip pointing to it. |
| `yeet.ts` | Stages, commits, and pushes repository changes through the git workflow. |

`repository-context.ts` stores metadata in `~/.pi/agent/repository-context.json`. Edit a repository entry to correct its GitHub URL, visibility, or `ci` locations, then run `/reload`.

## Development

```sh
bun install --frozen-lockfile
bun run verify
```

Use `bun fmt` to apply formatting. Restart Pi or run `/reload` after changing extension code. `/reload` keeps the running subagent manager so subagents survive it, so restart Pi after changing `background/src/manager.ts` or its backends.

Bun manages dependencies and commands.

## Layout

Keep small extensions as top-level `.ts` files. Use a directory with `index.ts` once an extension needs multiple modules. Colocate unit tests as `*.test.ts`; reserve `test/` for integration tests.
