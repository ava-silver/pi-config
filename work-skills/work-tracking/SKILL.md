---
name: work-tracking
description: How we track work in Jira at Datadog -- when work needs a ticket, what a ticket must contain, and keeping tickets current. Load whenever you read, create, edit, or plan around Jira tickets or Confluence pages.
user_invocable: false
---

# Work tracking

The Jira ticket is the spec and source of truth for the work. Agents build from it, so a ticket must be accurate, deliberate, and current. When a branch is named `ava.silver/<ticket>/...`, that ticket is the spec for the work.

## When work needs a ticket

- Small fixes and chores need no ticket. Use a chore branch and a PR.
- Tech debt tickets go under the SVLS epic [SVLS-7286](https://datadoghq.atlassian.net/browse/SVLS-7286) ("ONE Non-OKR / Tech Debt") unless the user names another parent.
- Create tickets only when the user asks. Raise out-of-scope findings, follow-ups, and ideas in chat instead.

## What a ticket contains

Every ticket must be ready to develop on: someone can pick it up cold, with no open questions and no reading of other docs. Investigate before writing so what you state is accurate. If something needs a human call, ask the user instead of writing it down as a question. Write only at the level of detail that has actually been decided.

**Title** (becomes the Jira summary):
- **Outcome over activity:** name the result, not the effort. "Rate limiting in login endpoint", not "Investigate rate limiting".
- **Self-contained:** a reader scanning the backlog knows what it touches without opening it or its epic.
- **Specific:** the title alone distinguishes it from sibling tickets.
- **One PR's worth:** a single unit of work at the granularity of one merge, not a milestone or a sub-task.

**Description:**
- **Context:** why the work matters and what problem it solves. Inline the background; link hosted URLs (Confluence, Google Docs) for external docs, never local file paths. Don't restate what the title implies.
- **Code links** (optional): GitHub links to relevant packages, files, or lines.
- **Acceptance criteria:** concrete, checkable outcomes that define done. Each must be feasible to verify.
- **Caveats** (optional): edge cases, gotchas, or non-obvious decisions. Omit unless genuinely surprising.

Express blocking dependencies as Jira "Blocks" links, not description text.

## Keeping tickets current

The spec can change. When a decision changes the scope, approach, or acceptance criteria, update the ticket with the decision and why.

## acli

For write commands, ask for confirmation when the user has not already requested the change, then pass `--yes`. Pass descriptions with `--description-file`. `create` has no `--yes` flag. `edit` cannot set custom fields, so create with `acli jira workitem create --from-json` to set the team (`additionalAttributes: {"customfield_15831": {"id": "22498"}}`); it needs an ADF `description`. Use `--json` for structured output. If a command reports an authentication error, run `acli auth login` and retry.

Return ticket URLs as `https://datadoghq.atlassian.net/browse/<KEY>`.

### SVLS ticket defaults

| Field | Value |
|---|---|
| Project | SVLS (`15505`) |
| Issue type | Task (`10002`) |
| Team (`customfield_15831`) | Serverless Onboarding & Enablement (`22498`) |
| Priority | Omit entirely |
| Assignee | Leave blank unless requested |
| Parent (epic) | Always required -- ask if not provided |

### Team channel

"The team channel" means `#serverless-onboarding-and-enablement-eng` in Slack, the channel for Serverless Onboarding & Enablement. Campaign results post to `#serverless-campaigns`.

### Team IDs (`customfield_15831`)

| Team | ID |
|---|---|
| Agent | 19143 |
| APM | 19141 |
| App | 19140 |
| Data | 19139 |
| DevEx | 19142 |
| Integrations | 19144 |
| Serverless AWS | 22447 |
| Serverless Azure | 22448 |
| Serverless Cloud Tracing | 22451 |
| Serverless Edge Computing | 22450 |
| Serverless Experiences | 22449 |
| Serverless Onboarding & Enablement | 22498 |
