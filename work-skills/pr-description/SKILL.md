---
name: pr-description
description: "Use when writing or updating a PR description."
---

# PR description

Write the description from scratch, based on the PR's intent and diff -- not on what was debated in the conversation. Follow the `write` skill for prose style. Skip preambles and keep prose brief; the diff is the source of truth for implementation details.

Before writing, gather what you need to answer each section below. What that takes depends on where you run: the PR, its diff, linked issues, CI logs, related PRs, or the repository's PR template. If the available context doesn't establish why the change is needed, ask the author rather than inventing a reason.

Follow the repository's PR template when one exists, and merge these sections into it. Always include **Why**, **Summary**, and **Evidence** if equivalents are not available in the existing PR template. Add other sections as the change needs them.

```markdown
## Why

<!-- the failure, user impact, or other reason for the change. link related PRs, especially for cross-repo work -->

## Summary

<!-- the smallest visual that makes the key point clear (see ./summary-visuals.md), plus a few short bullets. don't restate the diff -->

## Evidence

<!-- before/after proof the change works, beyond routine CI. screenshots for visual changes (see frontend.md) -->
**Before:** <!-- the issue -->
**After:** <!-- the fixed result -->

## Merge danger <!-- only if reverting would cause problems -->

<!-- what makes reverting hard, and what else the change could affect -->
```

Evidence is required: a real run of the changed behavior through a representative consumer, such as a deployed function, a CLI invocation, an end-to-end test, or a screenshot of the UI. Unit tests, lint, and CI alone are not evidence. If you can't produce it, ask the user how before publishing.

Link to evidence a reviewer can open and check themselves, rather than only describing it: metric, log, and trace links pinned to the run's absolute time range; dashboards; CI job or deploy runs; screenshots. A source of truth is more convincing than prose and can't be fabricated. Keep the prose to what the reviewer should look for.

Prefer links that don't require creating a new resource like a dashboard or notebook; point to existing dashboards or telemetry explorer links instead.

Write the body to a temp file and pass it with `gh pr edit --body-file`. Read the current body first if the PR already has one.

To embed screenshots, reference each local file in the body as `![alt text](/path/to/file.png)` and pass the same path with `--attach` (`gh` 2.99 or later): `gh pr edit <n> --body-file body.md --attach /path/to/file.png`. `gh` uploads the file and rewrites the reference to the hosted URL.

For public repos, ensure that there is no sensitive data in any screenshots or other evidence (customer information, etc) included in the description. Test data/apps is fine.
