Include a before/after table with one row per visual case:

```html
<table>
<thead><tr><th>Case</th><th>Before</th><th>After</th></tr></thead>
<tbody>
<tr>
<td><!-- page or steps to reach it, and the expected difference --></td>
<td>

![<case> before](./<case>-before.png)

</td>
<td>

![<case> after](./<case>-after.png)

</td>
</tr>
</tbody>
</table>
```

- Include only cases with a visible UI difference, and state that difference in the **Case** cell.
- Make each case one viewport with one before and one after screenshot. Combine changes visible in the same viewport.
- Capture screenshots with the `browser` skill: before from the base branch or production, after from the PR's preview or local build. Save them as `<case>-before.png` and `<case>-after.png` in the body file's folder, then run `gh pr edit --body-file <dir>/body.md --attach <dir>/<case>-before.png --attach <dir>/<case>-after.png ...` from the repository. `gh` uploads each file and rewrites its reference in the body to the uploaded URL. If you can't capture a case, leave its cells empty.
- To reach a state that feature flags and permission overrides can't, add the smallest local mock. Capture before on the base branch and after on the PR branch with the same mock, then remove the mock. Never commit a temporary mock.
- Keep existing screenshots in the table.

To get the branch hash for preview links, run `yarn hash --hash-only`.

- **Serverless-only:** `https://ddserverless-${HASH}.datadoghq.com/<inferred-path>`
- **Cross-team** (shared or non-Serverless code): include both `ddserverless-${HASH}` and `app-${HASH}` URLs.
- If the scope is ambiguous, ask.

Infer the path from changed files. Add feature flags as `?config_flag-name=true` URL parameters.
