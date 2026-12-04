# Sourced by claude.sh and codex.sh: the OSC 7577 report (Program Resume Protocol) Claude Code and Codex don't send
# yet. herdr-core (0.1.23+) then starts the agent again itself after a reboot, as it does Pi; panda-focus's typed
# resume line stays the fallback. Spec: https://www.superlogical.com/rex/docs/build/program-resume
# ponytail: no `clear=1` on a deliberate quit; the core drops a record 2s after its owner exits, so only a reboot
# within those 2s brings a quit agent back. Native support in the agents replaces this file.

# osc7577_report PID TIME FIELDS: one signed report. The token is hashed, never sent.
osc7577_report() {
  mac=$(printf '%s:%s' "pid=$1:time=$2:$3" "$OSC7577_TOKEN" | osc7577_sha) || return
  printf '\033]7577;pid=%s:time=%s:%s:mac=%s\033\\' "$1" "$2" "$3" "$mac"
}

osc7577_sha() {
  # openssl first: macOS always has it, and a `sha256sum` there may not read stdin.
  if command -v openssl >/dev/null; then openssl dgst -sha256 -r; else sha256sum; fi | cut -d' ' -f1
}

# osc7577_argv WORD...: the words, each base64, comma-separated.
osc7577_argv() {
  out=
  for w; do out="$out,$(printf %s "$w" | base64 | tr -d '\n')"; done
  printf %s "${out#,}"
}

# resume_report OWNER WORD...: tells the core, as the agent process OWNER, to run WORD... to bring it back. Written to
# OWNER's terminal: the agents keep hook output. Nothing without a token (not a resuming herdr-core terminal).
resume_report() {
  [ -n "${OSC7577_TOKEN:-}" ] || return 0
  owner=$1
  shift
  tty=$(ps -o tty= -p "$owner" 2>/dev/null | tr -d ' ')
  case $tty in '' | '?'*) return 0 ;; esac
  osc7577_report "$owner" "$(date +%s)" "argv=$(osc7577_argv "$@")" >"/dev/$tty" 2>/dev/null || :
}

# agent_pid: the agent that ran this hook (its parent, or the parent's parent when a shell runs the hook).
agent_pid() {
  p=$PPID
  case $(ps -o comm= -p "$p" 2>/dev/null) in *sh) p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ') ;; esac
  printf %s "$p"
}
