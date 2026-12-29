{
  inputs,
  lib,
  pkgs,
  config,
  ...
}: let
  inherit (pkgs.stdenv.hostPlatform) system;
  profile = config.myHomeManager.aiProfile;
  llmAgentsPackages = inputs.llm-agents.packages.${system};
  customModules = import ../../../../custom-home-manager-options;
in {
  imports = [
    customModules.antigravity-cli
    customModules.beads
    customModules.caveman
    customModules.codex
    customModules.icm
    customModules.oh-my-pi
    customModules.pi
    customModules.plannotator
    customModules.rtk
    ./profile-option.nix
    ./common
    ./agy
    ./claude-code
    ./codex
    ./copilot
    ./factory
    ./grok
    ./omp
    ./opencode
    ./pi
  ];

  options.myHomeManager.ai-tools = {
    agy.enable = lib.mkEnableOption "Antigravity CLI (agy) configuration";
    claude-code.enable = lib.mkEnableOption "Claude Code configuration";
    codex.enable = lib.mkEnableOption "Codex configuration";
    copilot.enable = lib.mkEnableOption "GitHub Copilot CLI configuration";
    factory.enable = lib.mkEnableOption "Factory.ai configuration";
    grok.enable = lib.mkEnableOption "Grok Build CLI configuration";
    omp.enable = lib.mkEnableOption "Oh My Pi configuration";
    opencode.enable = lib.mkEnableOption "OpenCode configuration";
    pi.enable = lib.mkEnableOption "Pi configuration";
  };

  config = {
    myHomeManager.ai-tools = {
      agy.enable = lib.mkDefault (profile == "personal");
      claude-code.enable = lib.mkDefault (profile == "personal");
      codex.enable = lib.mkDefault (profile == "personal");
      grok.enable = lib.mkDefault (profile == "personal");
      copilot.enable = lib.mkDefault (profile == "work");
      pi.enable = lib.mkDefault true;
    };

    programs.beads = {
      enable = true;
      server.enable = true;
    };

    home.activation.seedAgentBrowserConfig = lib.hm.dag.entryAfter ["writeBoundary"] ''
      run ${pkgs.bash}/bin/bash -eu -c ${lib.escapeShellArg
        /*
        bash
        */
        ''
          dir="$HOME/.agent-browser"
          file="$dir/config.json"
          mkdir -p "$dir"
          if [[ -L $file || ( -e $file && ! -f $file ) ]]; then
            echo "Skipping $file: not a regular file." >&2
            exit 0
          fi
          tmp=$(mktemp -d "$dir/.seed.XXXXXX")
          trap 'rm -rf "$tmp"' EXIT
          if [[ -f $file ]]; then
            cp "$file" "$tmp/original"
            input="$tmp/original"
          else
            input=${pkgs.writeText "empty-config.json" "{}"}
          fi
          umask 077
          ${lib.getExe pkgs.jq} -s '
            if length != 1 or (.[0] | type != "object") then error("expected one JSON object")
            elif (.[0] | has("idleTimeout")) then empty
            else .[0] + {idleTimeout: "5m"} end
          ' "$input" > "$tmp/config" || { echo "Skipping invalid $file" >&2; exit 0; }
          [[ -s $tmp/config ]] || exit 0
          if [[ ! -f $tmp/original ]]; then
            ${pkgs.coreutils}/bin/ln -T "$tmp/config" "$file"
          # ponytail: closing the race between comparison and rename requires coordination with other writers.
          elif [[ ! -L $file ]] && ${pkgs.diffutils}/bin/cmp -s "$file" "$tmp/original"; then
            ${pkgs.coreutils}/bin/mv -T "$tmp/config" "$file"
          fi
        ''}
    '';

    xdg.configFile."orch/config.toml".source = (pkgs.formats.toml {}).generate "orch-config.toml" {
      worker.default = {
        harness = "pi";
        model = "cliproxyapi/gpt-6.3-astra";
        effort = "medium";
      };
      claude = {
        harness = "claude";
        model = "claude-opus-5-6";
        effort = "medium";
        review.main = {
          model = "claude-sonnet-5-6";
          effort = "high";
        };
      };
      gpt = {
        harness = "codex";
        model = "gpt-6.3-astra";
        effort = "medium";
      };
      gemini = {
        harness = "agy";
        model = "gemini-4-neon";
        effort = "xhigh";
        enabled = false;
      };
      grok = {
        harness = "grok";
        model = "grok-4.7";
        effort = "high";
      };
      review.main = {
        order = ["gpt" "claude" "gemini" "grok"];
        allow_author = false;
      };
      review.visual = {
        order = ["gemini" "claude"];
        allow_author = true;
        optional = true;
      };
    };

    home.packages =
      [
        llmAgentsPackages.qmd
        llmAgentsPackages.codegraph
        # llmAgentsPackages.agentsview
        llmAgentsPackages.skills
        llmAgentsPackages.agent-browser
        llmAgentsPackages.open-code-review
        inputs.self.packages.${system}.before-and-after
        inputs.agent-skills.packages.${system}.orch

        # for before-and-after skill
        pkgs.imagemagick
        pkgs.ffmpeg
      ]
      ++ lib.optionals pkgs.stdenv.hostPlatform.isLinux [
        # llmAgentsPackages.t3code-desktop
        # llmAgentsPackages.chatgpt
      ];
  };
}
