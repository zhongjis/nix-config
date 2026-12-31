{
  config,
  inputs,
  lib,
  pkgs,
  ...
}: let
  stylixEnabled = config.stylix.enable or false;
  fleetKey =
    if pkgs.stdenv.hostPlatform.isDarwin
    then "cmd-shift-a"
    else "ctrl-shift-a";
  needsKey =
    if pkgs.stdenv.hostPlatform.isDarwin
    then "cmd-shift-j"
    else "ctrl-shift-j";
  snoozeKey =
    if pkgs.stdenv.hostPlatform.isDarwin
    then "cmd-shift-d"
    else "ctrl-shift-d";
  # panda-focus's session hooks, passed per launch instead of installed into Claude Code, Pi, Codex and Copilot.
  # agy has no per-launch plugin flag: its hook is a plugin linked into agy's plugins folder below.
  integrations = "${config.xdg.configHome}/herdr-app/mods/panda-focus/integrations";
  # The writable mod copy has no executable bits. orch execs delivery commands directly.
  deliver = name: pkgs.writeShellScript "${name}-inbox-deliver" (builtins.readFile ./mods/panda-focus/integrations/${name}-inbox-deliver.sh);
  # Shim only the agents this profile installs.
  aiToolOn = name: (config.myHomeManager.ai-tools.enable or false) && (config.myHomeManager.ai-tools.${name}.enable or false);
  # Runs the next `name` on PATH after itself; inside Herdr (HC_TERMINAL_ID) it adds `flags`.
  # PATH stays as it is, so the agent's children (start-worker.sh's `hc run`) keep the shims.
  agentShim = name: flags:
    pkgs.writeShellScriptBin name ''
      real=
      IFS=: read -ra dirs <<<"$PATH"
      for d in "''${dirs[@]}"; do
        if [ -x "$d/${name}" ] && ! [ "$d/${name}" -ef "$0" ]; then real=$d/${name}; break; fi
      done
      [ -n "$real" ] || { echo "${name}: not found on PATH" >&2; exit 127; }
      unset ORCH_INBOX_VERIFIED
      [ -n "''${HC_TERMINAL_ID:-}" ] || exec "$real" "$@"
      ${lib.optionalString (name == "codex") ''
        # queue rejects the hook trust flag added by our interactive Codex wrapper.
        if [[ ''${1:-} == queue ]]; then exec ${inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.codex}/bin/codex "$@"; fi
        # codex.sh needs jq to tell a /btw side chat from the main conversation.
        export HERDR_CODEX_PATH="$PATH:${pkgs.jq}/bin"
      ''}
      ${lib.optionalString (lib.elem name ["claude" "pi" "codex"]) ''
        ${builtins.readFile ./scripts/inbox-launch.sh}
        if inbox_tui ${name} "$@" && ${pkgs.coreutils}/bin/timeout 2 orch inbox wait --help >/dev/null 2>&1; then
          export ORCH_INBOX_VERIFIED=1
          ${lib.optionalString (name == "claude") ''export HERDR_INBOX_TIMEOUT=${pkgs.coreutils}/bin/timeout''}
          ${lib.optionalString (name == "codex") ''[[ $daemon == off ]] || set -- --no-daemon "$@"''}
        fi
      ''}
      exec "$real" ${flags} "$@"
    '';
  agentShims = pkgs.symlinkJoin {
    name = "herdr-agent-shims";
    paths =
      lib.optional (aiToolOn "claude-code") (agentShim "claude" "--plugin-dir ${lib.escapeShellArg "${integrations}/claude-plugin"}")
      ++ lib.optional (aiToolOn "pi") (agentShim "pi" "-e ${lib.escapeShellArg "${integrations}/pi.ts"}")
      # Codex runs an inline hook only once trusted (/hooks); the trust is kept in ~/.codex/config.toml.
      ++ lib.optional (aiToolOn "codex") (agentShim "codex" "-c ${lib.escapeShellArg ''hooks.SessionStart=[{hooks=[{type="command",command="exec env ORCH_INBOX_PYTHON=${pkgs.python3}/bin/python3 sh ${integrations}/codex.sh --inbox ${deliver "codex"}",timeout=10}]}]''}")
      ++ lib.optional (config.programs.antigravity-cli.enable or false) (agentShim "agy" "")
      ++ lib.optional (aiToolOn "grok") (agentShim "grok" "")
      ++ lib.optional (aiToolOn "copilot") (agentShim "copilot" "--plugin-dir ${lib.escapeShellArg "${integrations}/copilot-plugin"}");
  };
in {
  imports = [
    ../../../../custom-home-manager-options/herdr-app
  ];

  home.packages = [
    inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.herdr-core
    (pkgs.writeShellScriptBin "sessionizer" ''
      export PATH=${lib.makeBinPath [pkgs.jq pkgs.fzf pkgs.findutils pkgs.coreutils pkgs.gnused config.programs.herdr-app.package]}:"$PATH"
      ${builtins.readFile ./scripts/herdr-sessionizer.sh}
    '')
  ];

  home.file = lib.mkMerge [
    (lib.mkIf (aiToolOn "grok") {
      ".grok/hooks/herdr-session.json".text = builtins.toJSON {
        hooks.SessionStart = [
          {
            hooks = [
              {
                type = "command";
                command = "exec sh ${lib.escapeShellArg "${integrations}/grok.sh"}";
              }
            ];
          }
        ];
      };
    })

    # agy finds plugins (plugin.json plus a root hooks.json) in its plugins folder, symlinks included.
    # The hook itself does nothing outside Herdr terminals.
    (lib.mkIf (config.programs.antigravity-cli.enable or false) {
      ".gemini/config/plugins/herdr-app-session/plugin.json".text = builtins.toJSON {
        name = "herdr-app-session";
        version = "1.0.0";
        description = "Herdr panda-focus session hook: labels agy terminals inside Herdr with their resume line.";
      };
      ".gemini/config/plugins/herdr-app-session/hooks.json".text = builtins.toJSON {
        herdr-resume.SessionStart = [
          {
            type = "command";
            command = "env ORCH_INBOX_PYTHON=${pkgs.python3}/bin/python3 sh ${lib.escapeShellArg "${integrations}/agy.sh"} --inbox ${deliver "agy"}";
          }
        ];
      };
    })
  ];

  # Only Herdr's shells (agents from the app, typed, resumed after a reboot) see the shims.
  programs.zsh.initContent = lib.mkAfter ''
    [[ -n $HC_TERMINAL_ID ]] && path=(${agentShims}/bin $path)
  '';

  programs.herdr-app = {
    enable = true;
    settings =
      {
        telemetry = false;
        sounds.enabled = true;
      }
      // lib.optionalAttrs stylixEnabled ({
          font = config.stylix.fonts.monospace.name;
          theme = "stylix";
        }
        // lib.optionalAttrs (lib.elem config.stylix.polarity ["dark" "light"]) {
          appearance = config.stylix.polarity;
        });
    # Base16 palette in Herdr's theme format; the ANSI order matches Stylix's ghostty palette.
    themes = lib.optionalAttrs stylixEnabled {
      stylix = with config.lib.stylix.colors.withHashtag; {
        background = base00;
        foreground = base05;
        selection = base02;
        cursor = base05;
        ansi = [
          base00
          base08
          base0B
          base0A
          base0D
          base0E
          base0C
          base05
          base03
          base08
          base0B
          base0A
          base0D
          base0E
          base0C
          base07
        ];
        colors = {
          accent = base0D;
          working = base0A;
          blocked = base08;
          done = base0B;
          idle = base03;
        };
      };
    };
    keys = {
      global = {
        "ctrl-shift-f" = "mod.open:picker";
        "ctrl-b" = "mod.open:tmux-prefix";
        "cmd-e" = "mod.open:filetree";
        "cmd-shift-e" = "filetree.reveal";
        "cmd-o" = "filetree.recent";
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-shift-p"
          else "ctrl-shift-p"
        } = "app.palette";
        # New-tab menu: a terminal, or press 1-9 to start an installed agent.
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-shift-t"
          else "ctrl-shift-t"
        } = "mod.open:new-menu";
      };
      # Herdr seeds its default keymap only into a new keys.json; one created by
      # activation first has none, so keep the terminal clipboard keys here.
      terminal = {
        "cmd-c" = "terminal.copy";
        "cmd-v" = "terminal.paste";
        "ctrl-v" = "terminal.paste_image";
        # tmux-style prefix (tmux-prefix mod); Ctrl+B twice sends a literal Ctrl+B.
        "ctrl-b" = "mod.open:tmux-prefix";
      };
      "mod:tmux-prefix"."ctrl-b" = "tmux-prefix.send-prefix";
      # herdr-panda: Cmd/Ctrl+Shift+S settles the focused agent (panda-focus mod); Cmd/Ctrl+Shift+A toggles the
      # Agents panel (fleet mod, through panda-tabs' panel buttons).
      "layout:herdr-panda" = {
        "cmd-shift-s" = "panda-focus.settle";
        "ctrl-shift-s" = "panda-focus.settle";
        ${fleetKey} = "panda-tabs.fleet";
        # Jumps to the next agent or task that needs the person.
        ${needsKey} = "panda-focus.next-needs";
        # Snoozes the agent in view, or wakes it when it is snoozed.
        ${snoozeKey} = "panda-focus.snooze";
        # Walks the sidebar's cards in order; Search filters them.
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-]"
          else "ctrl-alt-]"
        } = "panda-focus.next";
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-["
          else "ctrl-alt-["
        } = "panda-focus.prev";
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-p"
          else "ctrl-alt-p"
        } = "panda-focus.search";
        # Undoes the last Settle batch; opens Clean up (settled agents, idle shells, programs left running).
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-shift-z"
          else "ctrl-shift-z"
        } = "panda-focus.undo";
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-shift-r"
          else "ctrl-shift-r"
        } = "panda-focus.cleanup";
        # Opens the branch's commits (merge-base with origin/HEAD) in hunk beside the agent.
        ${
          if pkgs.stdenv.hostPlatform.isDarwin
          then "cmd-shift-g"
          else "ctrl-shift-g"
        } = "hunk-review.branch";
      };
    };
    # Herdr's default `main` layout with the panda-focus agent cards in the sidebar and an Agents panel on the right.
    # Herdr uses the background alpha for the window and its RGB for terminal cells.
    layouts.herdr-panda = lib.recursiveUpdate (lib.importJSON ./layouts/herdr-panda.json) (lib.optionalAttrs stylixEnabled {
      colors.background = "${config.lib.stylix.colors.withHashtag.base00}00";
    });
    # Mods linking files from mods/shared come from the whole mods folder, so the links resolve when copied.
    mods = {
      panda-focus = "${./mods}/panda-focus";
      panda-subagents = "${./mods}/panda-subagents";
      # Agents panel: the focused agent's workers and their beads as a tree, in herdr-panda's right panel. Expanded over
      # the work area it is Fleet view: every session, its beads and agents (map or timeline).
      fleet = "${./mods}/fleet";
      # Herdr's `spaces` mod as one calm line per space: PR status dot, ahead/behind, repo and branch on hover.
      panda-spaces = "${./mods}/panda-spaces";
      # panda-spaces' right-click menu on a worktree without a space.
      panda-worktree-menu = ./mods/panda-worktree-menu;
      # Herdr's `tabs` mod with the review badge (hunk-review), Actions (panda-actions) and icon-only Agents/Files/PR/CI panel buttons.
      panda-tabs = "${./mods}/panda-tabs";
      # Saved commands per space (the tab bar's Actions split button); floating, so its commands always run.
      panda-actions = ./mods/panda-actions;
      # Herdr's `pane` header with a sub-agent count and unfocused splits receded.
      panda-pane = "${./mods}/panda-pane";
      # Herdr's `workspace-chrome` footer (Settings, Add machine) with centered icons on the collapsed rail.
      panda-chrome = ./mods/panda-chrome;
      panda-toast = ./mods/panda-toast;
      # Floating: counts per review scope for panda-tabs' badge, opens them in hunk beside the agent, sends hunk notes to the tab's agent.
      hunk-review = "${./mods}/hunk-review";
      # herdr.dev/mods/herdrdev/tmux-prefix
      tmux-prefix = ./mods/tmux-prefix;
      # Vendored and customized (not pinned); upstream LICENSE kept in each folder.
      # github.com/cybertron288/herdr-mods filetree with ChmaraX/herdr-nvim's vendored controller.
      filetree = "${./mods}/filetree";
      # github.com/cybertron288/herdr-mods file-icons; filetree reads its icons/.
      file-icons = ./mods/file-icons;
      # github.com/jjangsky/herdr-pr-flow, fed by panda-spaces' PR list.
      pr-flow = ./mods/pr-flow;
      # github.com/cybertron288/herdr-mods ci-dash (GitHub Actions runs, dispatch, artifacts).
      ci-dash = ./mods/ci-dash;
      # github.com/DeevsDeevs/deevs-herdr-kit agent-browser.
      agent-browser = ./mods/agent-browser;
      # Jira + Linear issue popup; UI adapted from github.com/mrolafsson/herdr-linear.
      issues = ./mods/issues;
    };
  };
}
