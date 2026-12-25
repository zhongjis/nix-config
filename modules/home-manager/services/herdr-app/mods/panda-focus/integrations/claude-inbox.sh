#!/usr/bin/env bash
set -euo pipefail
# Claude interprets hook exit 2 as a wake, not a usage error.
[ -n "${HC_TERMINAL_ID:-}" ] && [ "${ORCH_INBOX_VERIFIED:-}" = 1 ] || exit 0
input=$(cat)
id=$(jq -er 'select(.agent_id == null) | .session_id | strings | select(test("^[0-9a-fA-F-]+$"))' <<<"$input" 2>/dev/null) || exit 0
command -v hc >/dev/null || PATH="$PATH:$HOME/.local/bin"
. "$(dirname "$0")/osc7577.sh"
ORCH_INBOX_PID=$(agent_pid)
export ORCH_INBOX_PID CLAUDE_CODE_SESSION_ID="$id"
unset PI_SESSION_ID CODEX_THREAD_ID ANTIGRAVITY_CONVERSATION_ID COPILOT_AGENT_SESSION_ID
umask 077
err=$(mktemp 2>/dev/null) || exit 0
trap 'rm -f "$err" 2>/dev/null' EXIT
# Claude receives the hook's stderr on a wake. Keep diagnostics in a private log instead.
log_dir="${XDG_STATE_HOME:-$HOME/.local/state}/orch/inbox"
if [ -d "$log_dir" ]; then
  find "$log_dir" -maxdepth 1 -type f -name 'claude.*' -mmin "+$((14 * 24 * 60 - 1))" -delete 2>/dev/null || :
fi
log=
log_failure() {
  local prefix line
  {
    if [ -z "$log" ]; then
      log=$(mkdir -p "$log_dir" && mktemp "$log_dir/claude.XXXXXX") || return 0
    fi
    printf -v prefix '%s terminal=%s thread=%s event=%s status=%s' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$HC_TERMINAL_ID" "$id" "$1" "$2"
    {
      printf '%s\n' "$prefix"
      while IFS= read -r line || [ -n "$line" ]; do
        printf '%s detail=%s\n' "$prefix" "$line"
      done <"$err"
    } >>"$log"
  } 2>/dev/null || :
}

SECONDS=0
resume_needed=
if jq -e '.source == "resume"' <<<"$input" >/dev/null; then
  ready="${XDG_CACHE_HOME:-$HOME/.cache}/orch/resumed-$ORCH_INBOX_PID-$id"
  # Give the synchronous hook its ten seconds to finish, even if it cannot write the marker.
  while [[ ! -f $ready && ! -f $ready.failed ]] && (( SECONDS < 10 )); do
    sleep 0.1
  done
  [ -f "$ready" ] || resume_needed=1
  rm -f "$ready" "$ready.failed" 2>/dev/null || :
fi

# Leave a minute before Claude discards the hook output at 24 hours.
while (( (remaining = 86340 - SECONDS) > 0 )); do
  kill -0 "$ORCH_INBOX_PID" 2>/dev/null || exit 0
  # Herdr may be unavailable or not have sampled the foreground yet.
  status=0
  pid=$({ hc get "$HC_TERMINAL_ID" --json | jq -r '.foreground.pid // .pid // empty'; } 2>"$err") || { status=$?; pid=; }
  if [ -z "$pid" ]; then
    if [ "$status" -ne 0 ] || [ -s "$err" ]; then log_failure foreground_lookup_failed "$status"; fi
    sleep 5
    continue
  fi
  [ "$pid" = "$ORCH_INBOX_PID" ] || exit 0

  if [ -n "$resume_needed" ]; then
    if { "$HERDR_INBOX_TIMEOUT" --foreground "$remaining" orch mode resume; } >/dev/null 2>"$err"; then
      resume_needed=
    else
      log_failure mode_resume_failed "$?"
      # A later retry could bind this terminal to a conversation the user has since left.
      if grep -Eq '^error=conversation_in_use([[:space:]]|$)' "$err"; then exit 0; fi
      sleep 5
    fi
    continue
  fi

  status=0
  pointer=$({ "$HERDR_INBOX_TIMEOUT" --foreground "$remaining" orch inbox wait; } 2>"$err") || status=$?
  case $status in
    0) [ -n "$pointer" ] || exit 0
       printf '%s\n' "$pointer" >&2
       exit 2 ;;
    124) echo 'Inbox wait expired. Nothing pending; end this turn to rearm.' >&2
         exit 2 ;;
    2) log_failure inbox_wait_failed "$status"
       exit 0 ;;
    4|5) exit 0 ;;
    1) if grep -Eq '^error=role_denied([[:space:]]|$)' "$err"; then exit 0; fi ;;
  esac
  log_failure inbox_wait_failed "$status"
  sleep 5
done
