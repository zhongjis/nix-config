{
  inputs,
  config,
  lib,
  pkgs,
  commonInstructions,
  aiProfileHelpers,
  currentSystemName,
  ...
}: let
  inherit (pkgs.stdenv.hostPlatform) system;
  aiCfg = config.myHomeManager.ai-tools;
  cliproxyapiEnabled =
    currentSystemName
    == "framework-16"
    && aiProfileHelpers.isPersonal
    && lib.attrByPath ["myHomeManager" "services" "cliproxyapi" "enable"] false config;
  llmAgentsPackages = inputs.llm-agents.packages.${system};
  codexContext = builtins.concatStringsSep "\n\n" (map builtins.readFile commonInstructions);
  selectedSkills = inputs.agent-skills.lib.skillsFor {
    profile = aiProfileHelpers.profile;
    harness = "codex";
  };

  dropNulls = value:
    if builtins.isAttrs value
    then lib.mapAttrs (_: dropNulls) (lib.filterAttrs (_: attrValue: attrValue != null) value)
    else if builtins.isList value
    then map dropNulls (lib.filter (item: item != null) value)
    else value;

  envHeaderVariable = value: let
    match = builtins.match "[{]env:([A-Za-z_][A-Za-z0-9_]*)[}]" value;
  in
    if match != null
    then builtins.elemAt match 0
    else null;

  normalizeMcpServer = server: let
    isUrlServer = (server.url or null) != null;
    enabled =
      if (server.enabled or null) != null
      then server.enabled
      else !(server.disabled or false);
    headers = server.http_headers or server.headers or {};
    staticHeaders = lib.filterAttrs (_: value: envHeaderVariable value == null) headers;
    envHeaders =
      lib.mapAttrs (_: value: envHeaderVariable value)
      (lib.filterAttrs (_: value: envHeaderVariable value != null) headers)
      // (server.env_http_headers or {});
    baseServer = {
      inherit enabled;
    };
  in
    dropNulls (
      if isUrlServer
      then
        baseServer
        // {
          url = server.url;
        }
        // lib.optionalAttrs (staticHeaders != {}) {
          http_headers = staticHeaders;
        }
        // lib.optionalAttrs (envHeaders != {}) {
          env_http_headers = envHeaders;
        }
      else
        baseServer
        // {
          command = server.command;
        }
        // lib.optionalAttrs ((server.args or []) != []) {
          args = server.args;
        }
        // lib.optionalAttrs ((server.env or {}) != {}) {
          env = server.env;
        }
    );

  codexMcpServers = lib.optionalAttrs config.programs.mcp.enable (
    lib.mapAttrs (
      _name: server: normalizeMcpServer server
    )
    config.programs.mcp.servers
  );
  codexSeedSettings =
    {
      approval_policy = "never";
      allow_login_shell = true;
      features.code_mode = true;
      sandbox_mode = "workspace-write";
      tui.copy_on_select = "always";

      shell_environment_policy = {
        "inherit" = "all";
        experimental_use_profile = true;
      };
    }
    // lib.optionalAttrs (codexMcpServers != {}) {
      mcp_servers = codexMcpServers;
    }
    # Route Codex through the local CLIProxyAPI; the proxy owns upstream credentials.
    # The seed adds only missing keys, so an existing model_provider wins.
    // lib.optionalAttrs cliproxyapiEnabled {
      model_provider = "cliproxyapi";
      model_providers.cliproxyapi = {
        name = "CLIProxyAPI";
        base_url = "http://127.0.0.1:8317/v1";
        wire_api = "responses";
        auth = {
          command = "cat";
          args = ["${config.xdg.stateHome}/cliproxyapi/api-keys/codex"];
        };
      };
    };
in {
  config = lib.mkIf (aiCfg.enable && aiCfg.codex.enable) {
    programs.codex = {
      enable = true;
      seedSettings = codexSeedSettings;
      caveman = {
        enable = true;
        mode = "full";
      };
      # Skip per-hook trust prompts: Codex re-asks whenever a hook's position or hash drifts
      # (plugin updates, hooks.json merges). Also trusts project .codex/hooks.json unvetted.
      package = pkgs.symlinkJoin {
        inherit (llmAgentsPackages.codex) name meta;
        paths = [llmAgentsPackages.codex];
        nativeBuildInputs = [pkgs.makeWrapper];
        postBuild = ''
          wrapProgram $out/bin/codex --add-flags --dangerously-bypass-hook-trust
        '';
      };
      icm.enable = true;
      plannotator.enable = true;
      rtk.enable = true;
      context = codexContext;
      rules = {};
      # Codex mutates ~/.codex/config.toml for project trust and local state.
      # Keep Home Manager from owning the live file; seed defaults via programs.codex.seedSettings.
      settings = {};
      skills = selectedSkills;
    };
  };
}
