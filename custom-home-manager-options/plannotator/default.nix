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
  # format for Pi or Antigravity CLI, so Antigravity CLI gets no plannotator-last.
  # Pi instead gets the upstream extension (piExtension), whose commands
  # replace the skills and read the message from Pi's session directly.
  agents = {
    "claude-code" = skillsFrom "claude" ["plannotator-review" "plannotator-annotate" "plannotator-last"];
    codex = skillsFrom "core" ["plannotator-review" "plannotator-annotate" "plannotator-last"];
    "github-copilot-cli" = skillsFrom "core" ["plannotator-review" "plannotator-annotate" "plannotator-last"];
    "antigravity-cli" = skillsFrom "core" ["plannotator-review" "plannotator-annotate"];
    pi = {};
  };

  # Built from the CLI's own derivation, so it shares its source, version and
  # offline Bun dependencies. The output holds apps/pi-extension and only the
  # node_modules store entries its runtime dependencies reach; Pi loads a local
  # package in place and installs nothing for it.
  # ponytail: rebuilds the whole CLI derivation (about 160 MB output) and
  # assumes llm-agents' plannotator build layout; switch to an upstream Nix
  # package for the extension if one appears.
  piExtension = cfg.package.overrideAttrs (old: {
    pname = "plannotator-pi-extension";
    postBuild =
      (old.postBuild or "")
      + ''
        bun run --cwd apps/pi-extension build
      '';
    installPhase = ''
      runHook preInstall
      bun ${./copy-pi-extension.js} $out
      runHook postInstall
    '';
    doInstallCheck = false;
  });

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
      (lib.mkIf (enabled "pi") {
        programs.pi.settings.packages = ["${piExtension}/apps/pi-extension"];
      })
    ]
    ++ lib.mapAttrsToList (agent: skills:
      lib.mkIf (enabled agent) {
        programs.${agent}.skills = skills;
      })
    agents
  );
}
