{
  config,
  lib,
  commonLsp,
  ...
}: let
  aiCfg = config.myHomeManager.ai-tools;
in {
  config = lib.mkIf (aiCfg.enable && aiCfg.pi.enable) {
    home.file.".pi/agent/lsp.json".text = builtins.toJSON {
      # The native TypeScript server does not watch files for Pi's client.
      lsp = lib.recursiveUpdate commonLsp {typescript.watchFiles = true;};
    };
  };
}
