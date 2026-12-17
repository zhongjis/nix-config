{
  inputs,
  self,
  lib,
  ...
}: let
  config = self.homeConfigurations."zshen@framework-16".config;
  rtkPackage = inputs.llm-agents.packages.x86_64-linux.rtk;
  activation = config.home.activation.rtkCodexHook;
  has = needle: lib.hasInfix needle;
in {
  testCodexIntegrationEnabled = {
    expr = config.programs.codex.rtk.enable;
    expected = true;
  };
  testPackageInstalled = {
    expr = builtins.any (package: package.drvPath == rtkPackage.drvPath) config.home.packages;
    expected = true;
  };
  testConfigFileManaged = {
    expr = config.home.file ? "rtk/config.toml";
    expected = true;
  };
  testCodexHookRunsAfterLinkGeneration = {
    expr = activation.after;
    expected = ["linkGeneration"];
  };
  testCodexHookScript = {
    expr = {
      writesHooksJson = has "/home/zshen/.codex/hooks.json" activation.data;
      runsRtkHook = has "/bin/rtk hook codex" activation.data;
      runsRtkInit = has "rtk init" activation.data;
    };
    expected = {
      writesHooksJson = true;
      runsRtkHook = true;
      runsRtkInit = false;
    };
  };
  testCodexContext = {
    expr = {
      mentionsBypass = has "rtk bypass" config.programs.codex.context;
      mentionsRtkMd = has "RTK.md" config.programs.codex.context;
    };
    expected = {
      mentionsBypass = true;
      mentionsRtkMd = false;
    };
  };
}
