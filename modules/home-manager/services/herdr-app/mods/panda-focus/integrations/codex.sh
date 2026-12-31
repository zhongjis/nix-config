#!/bin/sh
# Loaded per launch: inside Herdr terminals the `codex` shim passes this as a SessionStart hook (`-c hooks...`).
# Codex asks to trust it once (/hooks); the trust is kept in ~/.codex/config.toml.
# Labels this Codex's herdr-core terminal with the line that resumes its session
# (`resume=codex --no-daemon resume <id>`), so panda-focus can bring it back after a reboot. Codex starts a session
# on its first message, and again on /new. Does nothing outside herdr-core, or for a Codex that isn't the
# terminal's own program (`codex exec` run by another agent inherits the shim and the terminal id).

input=$(cat)
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
id=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F-]*\)".*/\1/p')
[ -n "$id" ] || exit 0
# `hc` lives in ~/.local/bin, which a terminal's PATH may lack.
# Codex runs hooks under a login shell, which can replace the shim's PATH.
PATH="${HERDR_CODEX_PATH:-$PATH}"
command -v hc >/dev/null || PATH="$PATH:$HOME/.local/bin"
# A /btw or /side chat starts a session in the main conversation's process: it must not take the terminal, its label
# or its inbox. A saved one says so on its transcript's first line; a temporary one has no transcript. A start that
# can't be told apart leaves the terminal as it is.
if command -v jq >/dev/null; then
  case $(printf '%s' "$input" | jq -r '.source // empty' 2>/dev/null) in
    startup | clear) ;;
    *)
      transcript=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
      head -n 1 "$transcript" 2>/dev/null | jq -e --arg id "$id" \
        '.payload.id == $id and .payload.thread_source != "tui_side_chat"' >/dev/null 2>&1 || exit 0
      ;;
  esac
fi
# The hook runs as a child of Codex itself: only the terminal's foreground Codex may label it.
# Before Herdr records the foreground, its directly launched process is available as .pid.
# Without jq the check is skipped, as a nested `codex exec` is rare.
if command -v jq >/dev/null; then
  snapshot=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null)
  fg=$(printf '%s' "$snapshot" | jq -r '.foreground.pid // empty' 2>/dev/null)
  [ -z "$fg" ] || [ "$fg" = "$PPID" ] || exit 0
  if [ -z "$fg" ] && [ "$(printf '%s' "$snapshot" | jq -r '.pid // empty' 2>/dev/null)" = "$PPID" ]; then
    fg=$PPID
  fi
fi
hc label "$HC_TERMINAL_ID" "resume=codex --no-daemon resume $id" >/dev/null || {
  echo "Herdr can't resume this session after a reboot: hc label failed" >&2
  exit 1
}
# The core brings it back itself (osc7577.sh); only a Codex checked to be the foreground one reports.
integrations=$(dirname "$0")
. "$integrations/osc7577.sh"
[ "${fg:-}" != "$PPID" ] || resume_report "$PPID" codex --no-daemon resume "$id"

if [ "${fg:-}" = "$PPID" ]; then
  unset PI_SESSION_ID CLAUDE_CODE_SESSION_ID ANTIGRAVITY_CONVERSATION_ID COPILOT_AGENT_SESSION_ID
  export CODEX_THREAD_ID="$id"
  context=$(orch mode resume) || context=
  if [ "${1:-}" = --inbox ] && [ "${ORCH_INBOX_VERIFIED:-}" = 1 ]; then
    ORCH_INBOX_PID="$fg" "${ORCH_INBOX_PYTHON:-python3}" "$integrations/detached-inbox.py" --detach "$2"
  fi
  [ -z "$context" ] || printf '%s' "$context" | jq -Rs '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: .}}'
fi
