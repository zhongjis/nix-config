#!/bin/sh
# Loaded per launch: inside Herdr terminals the `claude` shim passes claude-plugin/ (--plugin-dir), whose hook runs this.
# Claude Code SessionStart hook: labels this Claude's herdr-core terminal with the line that resumes its session
# (`resume=claude --resume <id>`), so panda-focus can bring it back after a reboot. Runs again on /clear,
# /resume and compaction. Does nothing outside herdr-core or for sub-agents.
# After a compaction, `orch-context=orch:<role>` runs `orch epic context` (orchestrator) or `orch agent context` (worker); a script path runs that script.
# After /clear, an `orch:orchestrator` terminal runs `orch epic stop`: clearing ends orchestrator mode.
# Its output comes back in context, since compaction summarizes the session's state away.

input=$(cat)
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
case "$input" in *'"agent_id"'*) exit 0 ;; esac
id=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F-]*\)".*/\1/p')
[ -n "$id" ] || exit 0
# `hc` lives in ~/.local/bin, which a terminal's PATH may lack.
PATH="$PATH:$HOME/.local/bin"
unset CODEX_THREAD_ID PI_SESSION_ID ANTIGRAVITY_CONVERSATION_ID COPILOT_AGENT_SESSION_ID
hc label "$HC_TERMINAL_ID" "resume=claude --resume $id" >/dev/null || {
  echo "Herdr can't resume this session after a reboot: hc label failed" >&2
  exit 1
}

if command -v jq >/dev/null; then
  previous=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null)
  owner=$(printf '%s' "$previous" | jq -r '.labels["orch-owner"] // empty' 2>/dev/null)
  case "$input" in
    *'"source"'*'"clear"'*)
      if [ -n "$owner" ]; then
        CLAUDE_CODE_SESSION_ID="$id" orch mode resume >/dev/null || exit 1
      elif [ "$(printf '%s' "$previous" | jq -r '.labels["orch-context"] // empty')" = orch:orchestrator ]; then
        (unset CODEX_THREAD_ID PI_SESSION_ID CLAUDE_CODE_SESSION_ID; orch epic stop) >/dev/null 2>&1 || :
      fi
      ;;
  esac
fi
# Best effort from here: a missing jq or label only loses the reminder; a label naming a missing script says so.
command -v jq >/dev/null || exit 0
# The core brings this Claude back itself (osc7577.sh) when it is the terminal's own program, not a `claude -p`
# another agent runs. Its Bash tool loses the token, so a command it runs can't replace the report.
if [ -n "${OSC7577_TOKEN:-}" ]; then
  [ -z "${CLAUDE_ENV_FILE:-}" ] || echo 'unset OSC7577_TOKEN' >>"$CLAUDE_ENV_FILE"
  . "$(dirname "$0")/osc7577.sh"
  owner=$(agent_pid)
  [ "$owner" != "$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null | jq -r '.foreground.pid // empty' 2>/dev/null)" ] ||
    resume_report "$owner" claude --resume "$id"
fi
# `model=<id>` lets an orchestrator read this Claude's model without the screen; a /model switch
# mid-session fires no SessionStart, so the label holds the model the session started or resumed with.
model=$(printf '%s' "$input" | jq -r '.model | if type == "string" then . elif type == "object" then (.id // empty) else empty end' 2>/dev/null)
[ -z "$model" ] || hc label "$HC_TERMINAL_ID" "model=$model" >/dev/null 2>&1 || :
export CLAUDE_CODE_SESSION_ID="$id"
case "$input" in
  *'"source"'*'"resume"'*)
    failed=
    context=$(orch mode resume) || failed=.failed
    # The parallel waiter starts only after a successful resume; it retries a failed one itself.
    if [ "${ORCH_INBOX_VERIFIED:-}" = 1 ]; then
      . "$(dirname "$0")/osc7577.sh"
      ready="${XDG_CACHE_HOME:-$HOME/.cache}/orch"
      mkdir -p "$ready" && touch "$ready/resumed-$(agent_pid)-$id$failed"
    fi
    [ -z "$failed" ] && [ -n "$context" ] &&
      printf '%s' "$context" | jq -Rs '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: .}}'
    exit 0 ;;
esac
case "$input" in *'"source"'*'"compact"'*) source=compact ;; *) exit 0 ;; esac
script=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null | jq -r '.labels["orch-context"] // empty' 2>/dev/null)
[ -n "$script" ] || exit 0
# /clear ends orchestrator mode, as --off does; it leaves worker terminals alone.
[ "$source" = compact ] || [ "$script" = orch:orchestrator ] || exit 0
# A directory is "executable" too: only a runnable file counts.
if [ "$script" = orch:orchestrator ] || [ "$script" = orch:worker ]; then
  orch=$(command -v orch) || orch=
  for candidate in "$HOME/.nix-profile/bin/orch" "/etc/profiles/per-user/$USER/bin/orch"; do
    [ -z "$orch" ] || break
    [ -f "$candidate" ] && [ -x "$candidate" ] && orch=$candidate
  done
  [ -n "$orch" ] || exit 0
  if [ "$script" = orch:worker ]; then context=$("$orch" agent context 2>/dev/null) || exit 0
  else
    "$orch" mode resume >/dev/null 2>&1 || :
    context=$("$orch" epic context 2>/dev/null) || exit 0
  fi
elif [ -f "$script" ] && [ -x "$script" ]; then
  context=$("$script" 2>/dev/null) || exit 0
else
  context="Orchestrator context script missing: $script. Run orch epic status --live before acting."
fi
[ -n "$context" ] || exit 0
printf '%s' "$context" | jq -Rs '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: .}}'
