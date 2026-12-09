---
name: slack-message
description: 'Write Slack messages in my voice. Use before drafting any Slack message, reply, or thread post, whether through slack_create_draft or the clipboard.'
---

# Slack message

Write like Ava texting a teammate: lowercase, casual, and link-first. The message carries the one point; links carry the details. This voice replaces the Google developer documentation style for Slack messages.

## Voice

- Write in lowercase, including the first word and tool or cloud names (azure, gcp, cloud run, dotnet). Keep acronyms uppercase (PR, RFC, CI, APM).
- Write the way people talk, with contractions and casual words: yall, lol, idk, afaik, imo, lmk, ty, nw. Don't use "cool" -- if asking for consensus, use "good" instead, like "does X sound good?".
- Put asides in parentheses or after `--`.
- Use emoji where Ava does: `:turtle-wave:` to open a new thread or an ask in a channel (never `:wave:`), `:headsup:` for announcements, and `:pr:` before a PR link.

## Shape

- Say only what the reader needs to act or reply, in one to three sentences. Cut background, recaps, and justification.
- Link instead of explaining. Put links inline on a few descriptive words: `see [this thread](url)`, `[the docs](url) don't mention it`. Write links in Markdown; Slack's `<url|text>` syntax doesn't render in drafts.
- Write a PR link as `:pr: [pr title](url/s)`. The `/s` suffix stops Slack from embedding a GitHub preview. Put each PR in a stack on its own line after one short lead-in, such as `quick stack to migrate from eslint to oxlint:`.
- Use plain sentences instead of headings or bold text. Use bullets only for lists of data, such as benchmark numbers.

## Examples

```text
:turtle-wave: could i get a review on [this PR](https://github.com/DataDog/datadog-ci/pull/2137/s) to consolidate api helpers in the datadog CLI?
```

```text
:turtle-wave: do we recommend adding labels to cloud run services for unified service tagging? im forgetting if the gcp integration picks them up -- does anyone know or should i do some digging?
```

```text
:headsup: the [lambda layer automation flow](url) is now done! this makes [adding a new runtime](url) pretty much self-service. i'll present on it tomorrow in the sync
```

- "The team channel" is `#serverless-onboarding-and-enablement-eng`.
