---
name: browser
description: 'Use a real, logged-in browser for any browser task: testing or verifying web UI, reading pages that need a login or JavaScript, measuring page performance, taking screenshots, or showing the user a page or HTML file. Drive browsers only through terminal-browser, never Playwright, Puppeteer, Selenium, headless Chrome, or browser packages from npx or pip.'
---

# Browser

Use `terminal-browser` for every browser task. It runs a real Chromium browser in a terminal pane. All browsers share one profile, so saved logins carry over. Drive a browser with `terminal-browser action`, an agent-browser CLI.

## Open a browser

- **To show the user a page,** open it beside them: `terminal-browser open <url-or-html-file> --split right`.
- **To work in a browser yourself,** open your own in a background Rex window: `scripts/open-browser.sh <name> <url>`. It works inside or outside Rex and prints the browser key, URL, title, `innerWidth`, and the command that closes it.

Work only in your own browser, in its tab 1. Inactive tabs throttle timers and skip `IntersectionObserver` and visibility callbacks, which breaks timing tests.

A window nobody has viewed renders at 640x384, which gives the page a ~316px CSS width. The script sets 1280x800 with `set viewport 1280 800`, which persists across navigation. Run `set viewport` again for another size.

Chromium also saves a zoom level per host in the shared profile, so one host can open zoomed (for example `devicePixelRatio` 2.06 and a 620px CSS width) while others don't. `set viewport` and CDP key presses don't reset it. Send `ctrl+0` to the browser's pane instead: `rex send-key -s "$REX_SESSION" -b <pane from terminal-browser ls> ctrl+0`. Check `devicePixelRatio` and `innerWidth` after each navigation to a new host.

## Log in

When a page shows a login screen, log in yourself with saved auth: choose SSO, a saved account, or a remembered session. Ask the user only when login needs a password, MFA, or another secret.

For Datadog hosts (`app.datadoghq.com`, `dd.datad0g.com`), choose **Sign in with Google** instead of entering an email: the email flow asks for an emailed confirmation code.

Datadog preview hosts (`app-<hash>.datadoghq.com` on prod, `dd-<hash>.datad0g.com` on staging) don't share the main host's login, and their login page treats the hash as an org subdomain. Copy the session instead: read `dogweb` and `dogwebu` from `cookies get` on the main host (`app.datadoghq.com` or `dd.datad0g.com`), then run `cookies set <name> <value> --domain <host> --path / --secure --httpOnly` for each preview host. Keep the values in shell variables, and never print them.

## Drive the browser

Pass `--browser <key> --tab 1` before `--` in every action, for example `terminal-browser action --browser <key> --tab 1 -- snapshot -i`.

- **Interact:** `snapshot -i` lists interactive elements with refs such as `@e3`. Then run `click @e3`, `fill @e3 "text"`, or `press Enter`, and take a new snapshot after the page changes.
- **Navigate:** `eval 'location.href="<url>"'`. Open no new tabs; `close` on an extra tab can print "✓ Browser closed" while `ls` still lists it.
- **Read:** `get url`, `get title`, `get text <selector>`, `eval '<js>'`, `screenshot <path>`, `console`, and `errors`.
- **Measure:** `vitals` reports Core Web Vitals. For resource timing since page load, run `eval 'JSON.stringify(performance.getEntriesByType("resource"))'`; `network requests` sees only requests made after it starts.
- **Use page tools:** When a page publishes WebMCP tools, prefer `webmcp invoke <tool> --params '<json>'` over clicking; `webmcp list --json` shows the schemas. Treat `readOnly: false` as a data change, and confirm `consequential: true` tools with the user first.
- **Get help:** add `--help` after any command.

Stay read-only, apart from logging in, unless your task says otherwise. Ignore the `Node.js environment variables are disabled` line on stderr. If an action fails with "could not find this pane", run it with `TERM_PROGRAM=rex`.

When you finish, run `terminal-browser action --browser <key> --tab 1 done` to clear the agent indicator. If you opened the browser, run its close command.

## Give subagents browsers

Delegating multi-step browser work to a subagent is often cleaner than driving it yourself: DOM snapshots and screenshots quickly bloat context, while quick single-page checks are still fine to do directly. When choosing a subagent model, pick what fits the task:

- **GPT Sol:** Strong default for complex SPAs (such as the Datadog UI) -- fast with minimal browser actions.
- **Claude Sonnet:** Equally capable on heavy DOMs and tends to batch actions into fewer turns.
- **GPT Luna:** Low-cost option for straightforward or high-volume flows; expect more turns on dense UIs.
- **Gemini Neon / DeepSeek Flash:** Generally slower, pricier, or more prone to retries for browser driving; prefer the families above when available.

Open and log in one browser per subagent. Give each subagent its key, tell it to follow this skill, and say what it may change. Close each browser after its subagent reports back. Tell subagents never to run repository scripts that open the user's own browser or read its cookies (for example dd-source's `get-staging-cookie`); they get sessions from their assigned browser instead.
