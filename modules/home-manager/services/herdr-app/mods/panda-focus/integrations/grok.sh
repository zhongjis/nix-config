#!/bin/sh
# Grok runs SessionStart through a shell and a Node helper. Reject nested Grok sessions.
set -eu
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
id=$(jq -er '.sessionId | select(test("^[0-9a-fA-F-]{36}$"))') || exit 0
snapshot=$(hc get "$HC_TERMINAL_ID" --json)
fg=$(printf '%s' "$snapshot" | jq -er '.foreground | select(.name == "grok") | .pid') || exit 0
pid=$PPID
while [ "$pid" != "$fg" ]; do
  case $(ps -o comm= -p "$pid") in *sh|node) ;; *) exit 0 ;; esac
  pid=$(ps -o ppid= -p "$pid" | tr -d ' ')
  [ -n "$pid" ] || exit 0
done
hc label "$HC_TERMINAL_ID" "resume=grok --resume $id" >/dev/null
. "$(dirname "$0")/osc7577.sh"
resume_report "$fg" grok --resume "$id"
