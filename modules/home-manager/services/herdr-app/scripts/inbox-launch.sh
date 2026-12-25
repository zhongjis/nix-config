# Sourced by the Herdr shims before adding their own flags. orch still decides eligibility.
inbox_tui() {
  [[ -t 0 && -t 1 ]] || return 1
  local harness=$1 arg value="" command=""
  daemon=on
  shift
  for arg in "${BEADS_ACTOR:-}" "${AGENT_BROWSER_NAMESPACE:-}"; do
    case $arg in r-*|c-*) return 1 ;; esac
  done
  for arg do
    if [[ -n $value ]]; then
      if [[ $value == --mode && ( $arg == json || $arg == rpc ) ]]; then return 1; fi
      value=
      continue
    fi
    case $arg in
      --) break ;;
      -h|--help|-v|-V|--version) return 1 ;;
    esac
    # The generated Codex shim reads daemon after this function returns.
    # shellcheck disable=SC2034
    case $harness:$arg in
      codex:--no-daemon) daemon=off; continue ;;
      pi:--mode|pi:--provider|pi:-e|pi:--extension|pi:--session|pi:--thinking|pi:--tools|\
      claude:--append-system-prompt|claude:--system-prompt|claude:--agent|claude:--settings|claude:--plugin-dir|claude:--permission-mode|claude:-n|claude:--name|\
      codex:-c|codex:--config|codex:-C|codex:--cd|codex:-p|codex:--profile|codex:-s|codex:--sandbox|codex:--enable|codex:--disable|\
      codex:-a|codex:--ask-for-approval|codex:-i|codex:--image|codex:--remote|codex:--remote-auth-token-env|codex:--local-provider|codex:--env|\
      *:--model|*:--add-dir|codex:-m) value=$arg; continue ;;
      pi:-p|pi:--print|pi:--mode=json|pi:--mode=rpc|pi:--export|pi:--list-models|claude:-p|claude:--print|claude:-cp|claude:-pc|claude:--safe-mode|claude:--bare|claude:--bg|claude:--background) return 1 ;;
      *:-*) continue ;;
    esac
    [[ -z $command ]] || continue
    command=$arg
    case $harness in
      pi)
        case $arg in
          install|remove|uninstall|update|list|config|auth|mcp) return 1 ;;
        esac ;;
      claude)
        case $arg in
          accept-program|agents|attach|auth|auto-mode|doctor|gateway|import|install|logs|mcp|plugin|plugins|purge|respawn|rm|setup-token|stop|kill|ultrareview|update|upgrade) return 1 ;;
        esac ;;
      codex)
        case $arg in
          agents|exec|e|review|login|logout|mcp|mcp-server|plugin|app-server|remote-control|completion|update|doctor|sandbox|debug|queue|archive|delete|migrate-rollouts|migrate-nfs-db|unarchive|exec-server|features|help) return 1 ;;
        esac ;;
    esac
  done
  return 0
}
