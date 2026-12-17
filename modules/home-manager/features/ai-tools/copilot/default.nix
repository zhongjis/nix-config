{
  config,
  inputs,
  lib,
  pkgs,
  commonInstructions,
  aiProfileHelpers,
  ...
}: let
  inherit (pkgs.stdenv.hostPlatform) system;
  aiCfg = config.myHomeManager.ai-tools;
  llmAgentsPackages = inputs.llm-agents.packages.${system};
  copilotContext = builtins.concatStringsSep "\n\n" (map builtins.readFile commonInstructions);
  selectedSkills = inputs.agent-skills.lib.skillsFor {
    profile = aiProfileHelpers.profile;
  };
  # Subfolders of a trusted folder are trusted, so these roots end the folder-trust prompt below them.
  trustedFolders = [
    "${config.home.homeDirectory}/personal"
    "${config.home.homeDirectory}/work"
  ];
in {
  config = lib.mkIf (aiCfg.enable && aiCfg.copilot.enable) {
    programs.github-copilot-cli = {
      enable = true;
      # Start every session in allow-all (yolo) mode.
      package = pkgs.symlinkJoin {
        inherit (llmAgentsPackages.copilot-cli) name meta;
        paths = [llmAgentsPackages.copilot-cli];
        nativeBuildInputs = [pkgs.makeWrapper];
        postBuild = ''
          wrapProgram $out/bin/copilot --add-flags --yolo
        '';
      };
      context = copilotContext;
      enableMcpIntegration = true;
      plannotator.enable = true;
      skills = selectedSkills;
      # Keep ~/.copilot/config.json mutable so Copilot can persist runtime state (e.g. trusted_folders).
      settings = {};
    };

    # Merge trustedFolders into the live config.json, keeping Copilot's runtime entries.
    # The file opens with // comment lines that jq cannot parse; they are kept as-is.
    home.activation.seedCopilotTrustedFolders = lib.hm.dag.entryAfter ["linkGeneration"] ''
      copilot_config="$HOME/.copilot/config.json"
      if [ -z "''${DRY_RUN_CMD:-}" ]; then
        mkdir -p "$HOME/.copilot"
        touch "$copilot_config"
        if copilot_body=$(${pkgs.gnused}/bin/sed '/^\/\//d' "$copilot_config" \
          | ${pkgs.jq}/bin/jq -s --argjson add ${lib.escapeShellArg (builtins.toJSON trustedFolders)} \
            '(.[0] // {}) | .trustedFolders = (((.trustedFolders // []) + $add) | unique)'); then
          copilot_tmp=$(mktemp "$copilot_config.XXXXXX")
          chmod 0600 "$copilot_tmp"
          { ${pkgs.gnused}/bin/sed -n '/^\/\//p' "$copilot_config"; printf '%s\n' "$copilot_body"; } > "$copilot_tmp"
          mv "$copilot_tmp" "$copilot_config"
        else
          echo "seedCopilotTrustedFolders: cannot parse $copilot_config; left unchanged" >&2
        fi
      fi
    '';
  };
}
