---
name: git-workflow
description: Ava's git workflow at Datadog. Load BEFORE any git, gt, or gh pr command -- including commits, pushes, branches, PRs, syncing, or worktrees -- and when reporting on a PR, requesting team review, or cleaning up after a merge. Detects whether the repository uses Graphite and selects the correct commands.
user_invocable: false
---

# Git Workflow

## Choose the workflow

Run `is-graphite` in the repository before choosing mutation or sync commands. It prints the status, and also exits 0 or 1 to match. Pass `-q` to suppress the text and rely on the exit code alone.

- `graphite set up` (exit 0) -- use the Graphite commands below.
- `graphite not set up` (exit 1) -- never use `gt`; use normal Git commands. `git cr` and `git ac` already adapt to either workflow. Note that for config repos like `dotfiles` or `skills`, you should just commit to the working branch.

## Branch ownership safety
Before changing commits, tracking, parents, or remotes, run `git branch --show-current` and confirm the branch is the current user's (`$USER/*`) or a repository default branch.

- Never run `gt track`, restack, reparent, push, commit, or otherwise mutate a coworker's branch or stack.
- A non-default branch outside `$USER/*` is not the user's unless the user explicitly says otherwise.
- If work depends on a coworker's branch, stop and ask the user to prepare the branch or worktree. Do not create or attach it yourself.

## Branch naming
Keep an existing branch name only when it passes the ownership check above. When creating your own branch, use `ava.silver/{ticket}/{short-description}` -- e.g. `ava.silver/svls-1234/fix-timeout`.
Chore/no-ticket: `ava.silver/chore/{description}`

## Starting work -- branch + first commit + PR in one shot
```bash
git cr svls-1234 short description here
# → creates branch, stages all, commits [SVLS-1234] short description here, opens PR
# chore: git cr chore short description → commit "chore: short description"
```

**Already on a branch** (e.g. in a worktree with no commits yet): skip `git cr`:
```bash
git ac short description here
# Graphite: gt ss --no-edit -q
# Normal Git: git push
```

## Stacked (child) PRs -- Graphite only
Use `git cr` from the parent branch; it applies the branch naming, ticket-prefixed commit, and PR creation in one step.

```bash
# On parent branch ava.silver/svls-1234/parent-work:
git cr svls-1235 child description here
# → creates ava.silver/svls-1235/child-description-here off the current branch,
#    stages all, commits, opens a child PR stacked on the parent
gt ss --no-edit -q   # pushes the full stack
```

Use `gt create` only when `git cr` can't produce the branch shape you need.

Keep every PR in a stack well-scoped and free of extraneous changes. Add each change to the PR where it fits best.

## Adding commits
```bash
git ac short description here   # stages all + commits (does NOT push)
# Graphite: gt ss --no-edit -q   # pushes the full stack and creates/updates its PRs
# Normal Git: git push
```

`git ac` auto-prepends the ticket from the branch name: `[SVLS-1234] short description`.

## Message style
Commit and branch messages describe intent, not the implementation detail. Keep them concise -- usually under seven words.

- Good: `pr feedback`, `fix redirect behavior`, `implement x feature`
- Avoid: `drop unneeded impl entry for connection_string_names passthrough`, `make flat sticky_settings local the source of truth`

## Key rules
- In Graphite repositories, use `gt ss --no-edit -q` instead of `git push` and `gt s` instead of `git pull`. `gt ss` pushes every branch in the stack and updates their PRs, and `gt s` restacks after pulling; plain Git does neither and leaves the stack out of sync.
- In non-Graphite repositories, use normal Git commands, including `git push`; `gt` isn't initialized there.
- After creating a PR, follow the PR lifecycle below.
- Do not add Claude as a co-author to any commit

## PR lifecycle

Check the PR's current state (CI, draft or ready, merged, Slack, Jira) before you act on it; the user may have acted already. For Slack, search `from:me in:#channel` instead of asking.

1. **Draft (agent):** open it as a draft. Show it to the user only after a reviewer subagent's review (`code-review`), green or explained CI (`fix-ci`), a description with evidence (`pr-description`), and a final diff with nothing beyond the agreed change.
2. **Ready (user, then agent):** after the user marks it ready, draft review requests for each owning team's channel as Slack drafts copied to the clipboard (`slack-message`), grouping related PRs.
3. **Merged (user, then agent):** clean up test resources, worktrees, and branches; move Jira tickets to Done once all their PRs merge; update plans; and do, ticket, or drop every leftover item.

## Worktrees
Live at `~/dd/{repo-name}.worktrees/{branch-name}/` (slashes → `-`).
```bash
git worktree add ~/dd/{repo}.worktrees/{branch} {branch}
git checkout $(git main)
```
