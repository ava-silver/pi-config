# <Project Name> — Tickets

> Template for `TICKETS.md`. One ticket per block, separated by `---`, each headed by its
> `[[TN]]` token numbered from `1` (no real keys until upload). The `work-tracking` skill
> defines what each title and section must contain. Never reference local files,
> milestone markers (e.g. `M1.1`), or `SCOPE.md`/`CONTEXT.md` sections.

## Cross-references

Every ticket is identified by the token `[[TN]]` — used in its `##` heading **and** in
every reference to it, in prose and in `### Dependencies`. `N` numbers the tickets from
`1` in order (e.g. `[[T3]]`). This is the only form allowed; never write a bare `Ticket 3`,
`Ticket #3`, `M1.2`, or a plain `## 3.` number. The heading is the lookup table: `## [[T3]]`
defines what every `[[T3]]` reference points at.

- Keep pairing the token with the name (per the skill's naming rule): `[[T3]] (auth middleware)`.
  The token is the substitution target; the `(name)` stays put for readability.
- Keep sibling titles in parallel grammatical shape so the set reads as a coherent plan.
- After upload, replace each heading's token with its real key — `## [SVLS-1234] Title` —
  so re-runs don't double-create, then find/replace every remaining `[[T3]]` →
  `[SVLS-1234](https://<domain>/browse/SVLS-1234)`. One replace per ticket; the token's
  rigid shape makes this safe. `rg '\[\[T\d+\]\]' TICKETS.md` must come back empty afterward.

---

## [[T1]] <Title>

**Summary:** one-liner of the work (becomes the Jira title).

**Context:** ...

**Code links:** (optional) ...

**Acceptance criteria:**
- [ ] ...

**Caveats / notes:** (optional) ...

### Dependencies
`[[T2]], [[T4]]` (or `none`; blocking only — omit soft/conceptual deps; these become Jira
"Blocks" links at upload, not description text)

---

## [[T2]] <Title>

**Summary:** ...

**Context:** ... (reference other tickets inline with the token, e.g. "extends the schema from [[T1]] (data model)")

**Code links:** ...

**Acceptance criteria:**
- [ ] ...

**Caveats / notes:** ...

### Dependencies
`none`
