{
  config,
  inputs,
  lib,
  pkgs,
  commonInstructions,
  grokIcm,
  ...
}: let
  ai = config.myHomeManager.ai-tools;
  grok = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.grok;
  skills = inputs.agent-skills.lib.skillsFor {profile = config.myHomeManager.aiProfile;} // grokIcm.skills;
  servers =
    lib.mapAttrs (name: server:
      lib.hm.mcp.transformMcpServer {
        inherit server;
        extraTransforms = [(lib.hm.mcp.wrapEnvFilesCommand {inherit name pkgs;})];
      })
    config.programs.mcp.servers
    // {icm = grokIcm.server;};
  python = pkgs.python3.withPackages (ps: [ps.tomlkit]);
in {
  config = lib.mkMerge [
    (lib.mkIf (ai.enable && ai.grok.enable) {
      programs.grok.icm.enable = true;
      home.packages = [grok];

      home.file =
        lib.mapAttrs' (name: source:
          lib.nameValuePair ".grok/skills/${name}" {inherit source;})
        skills
        // {
          ".grok/AGENTS.md".text = lib.concatStringsSep "\n\n" (map builtins.readFile commonInstructions ++ [grokIcm.context]);
          ".grok/hm-mcp.json".text = builtins.toJSON servers;
        };
    })
    {
      # Grok edits config.toml itself. Track managed servers across profile changes.
      home.activation.mergeGrokConfig = lib.hm.dag.entryAfter ["linkGeneration"] ''
        grok_old="''${oldGenPath:-}/home-files/.grok/hm-mcp.json"
        grok_new="$newGenPath/home-files/.grok/hm-mcp.json"
        if [[ -f "$grok_new" || ( -f "$grok_old" && -f "$HOME/.grok/config.toml" ) ]]; then
          run ${python}/bin/python ${./merge-config.py} "$HOME/.grok/config.toml" "$grok_old" "$grok_new"
        fi
      '';
    }
  ];
}
