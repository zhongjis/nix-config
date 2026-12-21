{
  inputs,
  self,
  lib,
  ...
}: let
  # Copilot CLI is off on this host; turn it on so all five agents are checked.
  config =
    (self.homeConfigurations."zshen@framework-16".extendModules {
      modules = [{myHomeManager.ai-tools.copilot.enable = true;}];
    }).config;
  package = inputs.llm-agents.packages.x86_64-linux.plannotator;
  agents = ["claude-code" "codex" "github-copilot-cli" "antigravity-cli" "pi"];
  skillsOf = agent: lib.filterAttrs (name: _: lib.hasPrefix "plannotator" name) config.programs.${agent}.skills;
  fromSource = variant: names: lib.genAttrs names (name: "${package.src}/apps/skills/${variant}/${name}");
  withLast = ["plannotator-annotate" "plannotator-last" "plannotator-review"];
  # `plannotator last` cannot read the session logs of Antigravity CLI.
  withoutLast = ["plannotator-annotate" "plannotator-review"];
in {
  testPackageInstalled = {
    expr = builtins.any (installed: installed.drvPath == package.drvPath) config.home.packages;
    expected = true;
  };
  testSkillsPerAgent = {
    expr = lib.genAttrs agents skillsOf;
    expected = {
      "claude-code" = fromSource "claude" withLast;
      codex = fromSource "core" withLast;
      "github-copilot-cli" = fromSource "core" withLast;
      "antigravity-cli" = fromSource "core" withoutLast;
      pi = {};
    };
  };
  testSkillFilesExistInSource = {
    expr = lib.filter (path: !builtins.pathExists "${path}/SKILL.md") (lib.concatMap (agent: builtins.attrValues (skillsOf agent)) agents);
    expected = [];
  };
  # Pi gets the upstream extension at the llm-agents CLI's version instead of skills.
  testPiExtension = {
    expr = lib.filter (entry: lib.hasInfix "plannotator" (builtins.toJSON entry)) config.programs.pi.settings.packages;
    expected = [
      {
        source = "git:github.com/backnotprop/plannotator@v${package.version}";
        extensions = ["apps/pi-extension"];
      }
    ];
  };
}
