{
  inputs,
  pkgs,
  lib,
  system,
  ...
}: let
  root = ../modules/home-manager/services/herdr-app;
  record =
    pkgs.writeShellScript "record"
    /*
    bash
    */
    ''
      printf '%s|%s|%s\n' "''${ORCH_INBOX_VERIFIED:-}" "''${HERDR_INBOX_TIMEOUT:-}" "$*" > "$HOME/result"
    '';
  hc =
    pkgs.writeShellScript "hc"
    /*
    bash
    */
    ''
      printf '{"foreground":{"pid":%s}}\n' "$HARNESS_PID"
    '';
  orch =
    pkgs.writeShellScript "orch"
    /*
    bash
    */
    ''
      if [[ "$*" == 'inbox wait --deliver '* ]]; then
        "$4" 'task=job agent=w report=r kind=done' && echo done >"$HOME/done"
      fi
    '';
  module =
    (inputs.home-manager.lib.homeManagerConfiguration {
      inherit pkgs;
      extraSpecialArgs.inputs.llm-agents.packages.${system}.codex = pkgs.writeShellScriptBin "codex" ''exec ${record} "$@"'';
      modules = [
        root
        {
          options.myHomeManager.ai-tools = lib.mkOption {type = lib.types.attrs;};
          config = {
            home = {
              username = "inbox";
              homeDirectory = "/build";
              stateVersion = "25.11";
            };
            programs.antigravity-cli.enable = true;
            myHomeManager.ai-tools = {
              enable = true;
              claude-code.enable = true;
              grok.enable = true;
              pi.enable = true;
              codex.enable = true;
            };
          };
        }
      ];
    }).config;
  grok = module.home.file.".grok/hooks/herdr-session.json".text;
  agy = module.home.file.".gemini/config/plugins/herdr-app-session/hooks.json".text;
in {
  systems = ["x86_64-linux"];
  build =
    pkgs.runCommand "herdr-inbox" {nativeBuildInputs = [pkgs.util-linux pkgs.zsh pkgs.jq];}
    /*
    bash
    */
    ''
      export HOME=$PWD HC_TERMINAL_ID=t1 ORCH_INBOX_VERIFIED=1 SHELL=${pkgs.bash}/bin/bash
      mkdir bin
      for tool in pi claude codex agy; do ln -s ${record} bin/$tool; done
      export PATH="$PWD/bin:$PATH"
      shims=$(zsh -fc '${module.programs.zsh.initContent}
        print -r -- $path[1]')
      export PATH="$shims:$PATH"
      launch() { script -qec "$1" /dev/null; }
      launch codex
      grep -q '^|' result && ! grep -q -- --no-daemon result || exit 1
      ln -s ${orch} bin/orch
      ln -s ${hc} bin/hc
      for command in 'pi --mode json' 'pi --mode=rpc' 'claude mcp list' 'claude --safe-mode' 'claude -cp hi' 'codex -a never exec hi' 'codex review' 'codex queue' 'codex --model example review' 'codex login status' 'AGENT_BROWSER_NAMESPACE=c-advice pi' 'BEADS_ACTOR=r-check claude' agy; do
        launch "$command"
        grep -q '^|' result || { echo "unexpected declaration: $command"; exit 1; }
      done
      launch 'BEADS_ACTOR=w-task pi'
      grep -q '^1|' result
      launch 'claude --append-system-prompt mcp'
      grep -q '^1|${pkgs.coreutils}/bin/timeout|' result
      launch 'claude -n update'
      grep -q '^1|' result
      launch 'codex "explain --no-daemon"'
      grep -q '^1|.* --no-daemon explain --no-daemon$' result
      launch 'codex -- --no-daemon'
      grep -q '^1|.* --no-daemon -- --no-daemon$' result
      mkdir -p .config/herdr-app/mods
      cp -rTL --no-preserve=mode,ownership ${root}/mods/panda-focus .config/herdr-app/mods/panda-focus
      hook=$(sed -n 's/.*command="\([^"]*\)".*/\1/p' result)
      agy=$(jq -r '."herdr-resume".SessionStart[0].command' <<<${lib.escapeShellArg agy})
      export HARNESS_PID=$$
      grok=$(jq -er '.hooks.SessionStart[0].hooks[0].command' <<<${lib.escapeShellArg grok})
      [[ "$grok" == *"/herdr-app/mods/panda-focus/integrations/grok.sh"* ]]
      mkfifo done
      for command in "$hook" "exec $agy"; do
        rm -f result
        sh -c "$command" <<<'{"session_id":"aa","conversationId":"aa","source":"startup"}'
        timeout 10 grep -q done done
        grep -q 'aa .*task=job agent=w report=r kind=done' result
      done
      touch "$out"
    '';
}
