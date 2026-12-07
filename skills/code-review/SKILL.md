---
name: code-review
description: 'Review a diff for correctness, spec alignment, repository standards, and maintainability.'
---

# Code Review
Review the change directly along two separate axes.

## Scope
1. Use the fixed point or diff scope the user supplies. If absent, ask for it.
2. For a git ref, verify it resolves and review `git diff <ref>...HEAD` plus `git log <ref>..HEAD --oneline`. Stop on an invalid ref or empty diff.
3. For working-tree scope, include staged, unstaged, and untracked changes.

## Running a review

When you own a change, scale the review to its size and risk: self-review with this rubric for small changes, one reviewer subagent for larger ones, and two in parallel (one focused on failures, one on design) for risky or ambiguous ones. Pick reviewers from a different model family than the author, such as Sol, Neon, Sonnet, or Opus for the hardest reviews. Verify findings before you act on them.

## Sources

Before reviewing, inspect relevant surrounding code and tests, then find:
- **Spec:** user-provided material, issue references in commits, or matching files under `docs/`, `specs/`, and `.scratch/`. If none exists, state that the Spec axis is limited to inferred behavior.
- **Standards:** infer norms from surrounding code, tests, and recurring repository patterns. Use dedicated coding-standard documents when clearly applicable. Explicit repo guidance overrides inferred conventions and heuristics; skip checks already enforced by tooling.

## Review

Inspect every changed hunk and report actionable findings with severity, file/line, evidence, impact, and a concrete fix.

### Verification

This applies to both axes. Validate every finding before reporting it: run the code, tests, or a minimal repro; trace the failure path; or look up the claim (callers, nullability, whether a pattern recurs). Do not give up because validation is hard; that shifts the work to the user. Try harder (build a repro, stub dependencies, read the source). If validation needs access you lack (for example credentials for an end-to-end test), ask the user for that specific help.

Every finding carries one status:
- `Verified: <how>` -- for example the test run, repro, traced path with file:line, or grep result.
- `Unverified: <what blocked it>` -- phrase the finding as a question, not an assertion.

Drop suspicions you could not validate and that are not worth asking about.

### Standards
Cite documented rules when present; otherwise show the recurring surrounding-code pattern. Apply these smell heuristics:

- **Mysterious Name:** a name hides what a value or operation means. Rename it; if no honest name fits, clarify the design.
- **Duplicated Code:** the same logic shape appears in multiple places. Extract the shared shape and call it from each site.
- **Feature Envy:** code reaches into another object's data more than its own. Move the behavior closer to the data.
- **Data Clumps:** the same fields or parameters repeatedly travel together. Bundle them into a type.
- **Primitive Obsession:** a primitive stands in for a domain concept. Introduce a small domain type.
- **Repeated Conditionals:** the same switch or if-cascade recurs. Centralize it with polymorphism or a shared map.
- **Shotgun Surgery:** one logical change requires scattered edits. Gather the changing behavior into one module.
- **Divergent Change:** one module changes for unrelated reasons. Split it by responsibility.
- **Speculative Generality:** abstractions, hooks, or extra parameters which aren't tied to a specific concept, or are only used in one place. Remove or inline them until needed.
- **Unjustified Guard:** a defensive construct (assertion on internal data/state, typeof checks, extra fallback default) which shouldn't be hit at runtime, or provide no additional benefit over letting the error bubble up normally. Use proper typing, and knowledge of the codebase to avoid these checks.
- **Message Chains:** callers navigate deep object graphs. Hide the traversal behind a method on the owning object.
- **Middle Man:** code mostly delegates without adding meaning. Remove it and call the real target directly.
- **Refused Bequest:** a subtype ignores most inherited behavior. Replace inheritance with composition.
- **Test Smells:** tests that break the `testing` skill, such as change-detector tests or unrequested regression tests. Rewrite them around required behavior, or remove them.

Also flag tangled functions, weak boundaries, and opaque tests when extracting steps, moving responsibility, or rewriting tests around observable behavior would reduce concrete change risk.
Label heuristic findings as maintainability judgements, not hard violations. Exclude personal taste and require a concrete readability, change-risk, or testability cost.

### Spec and Correctness

Find missing or partial requirements, scope creep, incorrect implementations, logic errors, regressions, crashes, security problems, data loss, races, leaks, broken error handling, contract or compatibility breaks, and tests that miss plausible failures. Quote the relevant requirement when available.

A ticket is the spec, but not every acceptance criterion belongs in one PR. Don't flag criteria the diff can't contain, such as monitors, dashboards, rollout, or follow-up PRs. Don't flag behavior as scope creep or speculative only because the ticket omits it; establish intent from the diff, surrounding code, tests, and user direction, and ask when it remains unclear.

## Output

Before writing output, reread each finding. Drop it or rephrase it as a question if its status lacks concrete evidence.

Report `## Standards` and `## Spec and Correctness` separately. If an axis has no findings, say so. End with finding counts and the highest-severity issue in each axis; do not collapse them into one ranking.
