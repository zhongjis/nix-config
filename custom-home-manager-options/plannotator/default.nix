{
  config,
  inputs,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.plannotator;
  inherit (pkgs.stdenv.hostPlatform) system;

  defaultPackage =
    if inputs ? llm-agents
    then inputs.llm-agents.packages.${system}.plannotator
    else null;

  # Skills come from the package's own source, so they match the binary's version.
  skillsFrom = variant: names:
    lib.genAttrs names (name: "${cfg.package.src}/apps/skills/${variant}/${name}");

  # `plannotator last` reads the calling agent's session log, and knows no log
  # format for Pi or Antigravity CLI, so those two get no plannotator-last.
  agents = {
    "claude-code" = skillsFrom "claude" ["plannotator-review" "plannotator-annotate" "plannotator-last"];
    codex = skillsFrom "core" ["plannotator-review" "plannotator-annotate" "plannotator-last"];
    "github-copilot-cli" = skillsFrom "core" ["plannotator-review" "plannotator-annotate" "plannotator-last"];
    "antigravity-cli" = skillsFrom "core" ["plannotator-review" "plannotator-annotate"];
    pi = skillsFrom "core" ["plannotator-review" "plannotator-annotate"];
  };

  enabled = agent: config.programs.${agent}.plannotator.enable;
in {
  options.programs =
    {
      plannotator.package = lib.mkOption {
        type = lib.types.nullOr lib.types.package;
        default = defaultPackage;
        defaultText = lib.literalExpression "inputs.llm-agents.packages.\${pkgs.stdenv.hostPlatform.system}.plannotator";
        description = "plannotator package shared by every agent integration; its source supplies the skills.";
      };
    }
    // lib.mapAttrs (agent: _: {
      plannotator.enable = lib.mkEnableOption "the plannotator command and its manual review skills for ${agent}";
    })
    agents;

  config = lib.mkMerge (
    [
      (lib.mkIf (lib.any enabled (lib.attrNames agents)) {
        assertions = [
          {
            assertion = cfg.package != null;
            message = ''
              programs.plannotator.package is null.
              If you import this module outside this flake, pass the package explicitly or provide inputs.llm-agents.
            '';
          }
        ];

        home.packages = [cfg.package];
      })
    ]
    ++ lib.mapAttrsToList (agent: skills:
      lib.mkIf (enabled agent) {
        programs.${agent}.skills = skills;
      })
    agents
  );
}
