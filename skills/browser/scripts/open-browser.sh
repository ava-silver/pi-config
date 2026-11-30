#!/usr/bin/env bash
# Usage: open-browser.sh <name> <url>
# Opens a terminal-browser in a background Rex window named browser-<name>
# (in a new Rex session when run outside Rex), sets a 1280x800 viewport, and
# prints the browser key, URL, title, innerWidth, and close command as JSON.
set -euo pipefail
if [[ $(uname -s) != Darwin ]]; then
  echo "This browser helper requires macOS." >&2
  exit 1
fi

name=$1 url=$2
open=(terminal-browser open "$url" --no-merge)
# The browser lives in Rex; without this, terminal-browser looks for the
# caller's own terminal (such as Ghostty) and reports Rex window ids as null.
export TERM_PROGRAM=rex

# Rex puts rex on PATH only inside its own terminals.
rex=$(command -v rex ||
  echo "$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex")

if [ -n "${REX_SESSION:-}" ]; then
  window=$("$rex" window new -s "$REX_SESSION" "browser-$name" --focus=false --json -- "${open[@]}" |
    jq -er '.window_id')
  close=("$rex" window close -s "$REX_SESSION" "$window")
else
  created=$("$rex" new "browser-$name" --json -- "${open[@]}")
  window=$(jq -er '.initial_windows[0].window_id' <<<"$created")
  close=("$rex" kill "$(jq -er '.session_id' <<<"$created")")
fi

key=""
for _ in $(seq 30); do
  key=$(terminal-browser ls --all --json 2>/dev/null |
    jq -r --arg w "$window" '.browsers[] | select(.pane.tab == $w) | .key')
  [ -n "$key" ] && break
  sleep 1
done
[ -n "$key" ] || { echo "No browser found for $window" >&2; exit 1; }

terminal-browser action --browser "$key" --tab 1 -- set viewport 1280 800 >/dev/null
sleep 2
terminal-browser action --browser "$key" --tab 1 \
  -- eval '({url: location.href, title: document.title, innerWidth})' 2>/dev/null |
  jq --arg key "$key" --arg close "$(printf '%q ' "${close[@]}")" '{key: $key} + . + {close: $close}'
