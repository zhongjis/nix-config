{
  config,
  inputs,
  pkgs,
  lib,
  commonInstructions,
  aiProfileHelpers,
  ...
}: let
  inherit (pkgs.stdenv.hostPlatform) system;
  aiCfg = config.myHomeManager.ai-tools;
  readInstruction = path: let
    override = ./instructions + "/${baseNameOf path}";
  in
    builtins.readFile (
      if builtins.pathExists override
      then override
      else path
    );
  llmAgentsPackages = inputs.llm-agents.packages.${system};
  sopsFile = inputs.self + "/secrets/ai-tokens.yaml";
  selectedSkills = inputs.agent-skills.lib.skillsFor {
    profile = aiProfileHelpers.profile;
    harness = "pi";
  };
in {
  imports = [
    ./lsp.nix
    ./models.nix
    ./packages.nix
    ./settings.nix
    ./stylix-theme.nix
  ];

  config = lib.mkIf (aiCfg.enable && aiCfg.pi.enable) {
    # OpenCode support disabled: hides built-in opencode/opencode-go providers from Pi.
    # sops.secrets.opencode_zen_api_key = {
    #   inherit sopsFile;
    # };

    programs.pi = {
      enable = true;
      package = llmAgentsPackages.pi.overrideAttrs (old: {
        preInstall =
          ''
            patch -p1 < ${./patches/codex-provider-errors.patch}
            ${lib.getExe pkgs.bun} ${./tests/codex-provider-errors.mjs} "$PWD/node_modules/@earendil-works/pi-ai"
          ''
          + (old.preInstall or "");
      });
      # ponytail: gates by "work" profile, not literally hostname. Today work==mac-m1-max 1:1,
      # so this deprovisions opencode/opencode-go for pi on mac only. A future second work-host
      # would also lose it; upgrade path = switch to hostname/currentSystemName if that happens.
      # opencodeApiKeyFile =
      #   if aiProfileHelpers.isWork
      #   then null
      #   else config.sops.secrets.opencode_zen_api_key.path;
      rtk.enable = true;
      icm.enable = true;
      plannotator.enable = true;
      skills = selectedSkills;
      context = builtins.concatStringsSep "\n\n" (map readInstruction commonInstructions);
      enableMcpIntegration = true;
      # pi-config grants read-only agents (Fu Xi, Wenchang) only this server.
      mcpServers = lib.optionalAttrs (config.programs.mcp.servers ? linear) {
        linear-readonly = let
          linear = config.programs.mcp.servers.linear;
        in {
          inherit (linear) command;
          args = map (url: "${url}/readonly") linear.args;
        };
      };
      keybindings."app.message.followUp" = "ctrl+shift+enter";
    };
  };
}
