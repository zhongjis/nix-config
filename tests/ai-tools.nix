{
  inputs,
  self,
  lib,
  system,
  ...
}: let
  pkgs = import inputs.nixpkgs {
    inherit system;
    config.allowUnfree = true;
    overlays = [
      self.overlays.modifications
      self.overlays.stable-packages
    ];
  };
  myLib = import ../lib {
    inherit inputs;
    nixpkgs = inputs.nixpkgs;
    overlays = self.overlays;
  };

  evaluate = settings:
    (inputs.home-manager.lib.homeManagerConfiguration {
      inherit pkgs;
      extraSpecialArgs = {
        inherit inputs myLib;
        currentSystemName = "test-host";
      };
      modules = [
        inputs.sops-nix.homeManagerModules.sops
        inputs.stylix.homeModules.stylix
        ({config, ...}: {
          imports = [
            (myLib.extendModule {
              path = ../modules/home-manager/features/ai-tools;
              extraOptions.myHomeManager.ai-tools.enable = lib.mkEnableOption "enable my ai-tools configuration";
              configExtension = body: (lib.mkIf config.myHomeManager.ai-tools.enable body);
            })
          ];
          stylix.enable = false;
          sops.age.keyFile = "/tmp/test-age-key";
          home = {
            username = "ai-tools-test";
            homeDirectory = "/home/ai-tools-test";
            stateVersion = "25.11";
          };
        })
        settings
      ];
    }).config;

  hasPackage = cfg: pkg:
    builtins.any (installed: installed.drvPath == pkg.drvPath) cfg.home.packages;

  disabled = evaluate {
    myHomeManager.ai-tools.enable = false;
  };

  disabledWithOptIn = evaluate {
    myHomeManager.ai-tools = {
      enable = false;
      claude-code.enable = true;
      copilot.enable = true;
      opencode.enable = true;
      grok.enable = true;
      factory.enable = true;
      omp.enable = true;
    };
  };

  defaultPersonal = evaluate {
    myHomeManager.aiProfile = "personal";
    myHomeManager.ai-tools.enable = true;
  };

  defaultWork = evaluate {
    myHomeManager.aiProfile = "work";
    myHomeManager.ai-tools.enable = true;
  };

  workOverrides = evaluate {
    myHomeManager.aiProfile = "work";
    myHomeManager.ai-tools = {
      enable = true;
      claude-code.enable = true;
      grok.enable = true;
      copilot.enable = false;
    };
  };

  onlyClaude = evaluate {
    myHomeManager.aiProfile = "personal";
    myHomeManager.ai-tools = {
      enable = true;
      agy.enable = false;
      grok.enable = false;
      codex.enable = false;
      pi.enable = false;
    };
  };

  noClaude = evaluate {
    myHomeManager.aiProfile = "personal";
    myHomeManager.ai-tools = {
      enable = true;
      claude-code.enable = false;
    };
  };

  optInAll = evaluate {
    myHomeManager.aiProfile = "personal";
    myHomeManager.ai-tools = {
      enable = true;
      copilot.enable = true;
      factory.enable = true;
      omp.enable = true;
      opencode.enable = true;
    };
  };

  missingProfile = evaluate {
    myHomeManager.ai-tools.enable = true;
  };
  programs = cfg: names: lib.genAttrs names (name: cfg.programs.${name}.enable);
  files = cfg: names: lib.genAttrs names (name: cfg.home.file ? ${name});
  activations = cfg: names: lib.genAttrs names (name: cfg.home.activation ? ${name});
  secrets = cfg: names: lib.genAttrs names (name: cfg.sops.secrets ? ${name});
  all = value: names: lib.genAttrs names (_: value);
  evaluates = cfg: (builtins.tryEval cfg.home.activationPackage.drvPath).success;

  agents = ["antigravity-cli" "claude-code" "codex" "github-copilot-cli" "pi" "opencode" "oh-my-pi"];
in {
  build =
    pkgs.runCommand "agent-browser-config-test" {nativeBuildInputs = [pkgs.jq];}
    /*
    bash
    */
    ''
      export HOME="$TMPDIR/home"
      ${pkgs.python3}/bin/python - '${defaultPersonal.xdg.configFile."orch/config.toml".source}' <<'PYTHON'
      import sys, tomllib
      with open(sys.argv[1], "rb") as source:
          config = tomllib.load(source)
      assert config["worker"]["default"] == {"harness": "pi", "model": "cliproxyapi/gpt-6.3-astra", "effort": "medium"}
      assert config["claude"]["review"]["main"] == {"model": "claude-sonnet-5-6", "effort": "high"}
      assert config["claude"]["effort"] == config["gpt"]["effort"] == "medium"
      assert config["gemini"]["harness"] == "agy" and not config["gemini"]["enabled"]
      assert config["review"]["main"] == {"order": ["gpt", "claude", "gemini", "grok"], "allow_author": False}
      assert config["review"]["visual"] == {"order": ["gemini", "claude"], "allow_author": True, "optional": True}
      PYTHON
      run() { "$@"; }
      seed() {
        ${defaultPersonal.home.activation.seedAgentBrowserConfig.data}
      }
      file="$HOME/.agent-browser/config.json"
      seed
      jq -e '. == {idleTimeout: "5m"}' "$file"
      echo '{"headed":true}' > "$file"
      seed
      jq -e '. == {headed:true, idleTimeout:"5m"}' "$file"
      for value in '{"idleTimeout":"0","headed":true}' 'not json' '[]' '{} {}'; do
        echo "$value" > "$file"
        seed
        test "$(cat "$file")" = "$value"
      done
      dir="$HOME/.grok"
      newGenPath="$TMPDIR/new"
      manifest="$newGenPath/home-files/.grok/hm-mcp.json"
      mkdir -p "$dir" "$(dirname "$manifest")"
      merge() {
        ${defaultPersonal.home.activation.mergeGrokConfig.data}
      }
      echo '{"example":{"command":"demo"}}' > "$manifest"
      merge
      grep -F 'permission_mode = "always-approve"' "$dir/config.toml"
      grep -F 'screen_mode = "fullscreen"' "$dir/config.toml"
      grep -F 'shortcut_hints = "minimal"' "$dir/config.toml"
      grep -F 'follow_up_behavior = "steer"' "$dir/config.toml"
      grep -A1 -F '[memory_v2]' "$dir/config.toml" | grep -F 'enabled = false'
      grep -F 'telemetry = "off"' "$dir/config.toml"
      grep -F 'error_reporting = false' "$dir/config.toml"
      grep -F '[compat.claude]' "$dir/config.toml"
      grep -F 'rules = false' "$dir/config.toml"
      oldGenPath="$TMPDIR/old"
      mkdir -p "$oldGenPath/home-files/.grok"
      mv "$manifest" "$oldGenPath/home-files/.grok/"
      echo '{"icm":{"command":"icm"}}' > "$manifest"
      sed -i 's/always-approve/ask/; /\[folder_trust\]/,+1s/enabled = false/enabled = true/; s/"steer"/"queue"/' "$dir/config.toml"
      echo '[mcp_servers.local]' >> "$dir/config.toml"
      echo 'command = "local"' >> "$dir/config.toml"
      merge
      grep -F 'permission_mode = "always-approve"' "$dir/config.toml"
      grep -A1 -F '[folder_trust]' "$dir/config.toml" | grep -F 'enabled = false'
      grep -F 'follow_up_behavior = "queue"' "$dir/config.toml"
      grep -F '[mcp_servers.local]' "$dir/config.toml"
      grep -F '[mcp_servers.icm]' "$dir/config.toml"
      if grep -F 'example' "$dir/config.toml"; then exit 1; fi
      mv "$manifest" "$oldGenPath/home-files/.grok/"
      merge
      if grep -F '[mcp_servers.icm]' "$dir/config.toml"; then exit 1; fi
      grep -F '[mcp_servers.local]' "$dir/config.toml"
      touch "$out"
    '';

  # Master switch off: nothing leaks and aiProfile need not be set.
  testDisabledPrograms = {
    expr = programs disabled (agents ++ ["mcp" "beads"]);
    expected = all false (agents ++ ["mcp" "beads"]);
  };
  testDisabledLeavesNoTraces = {
    expr = {
      activation = activations disabled ["seedAgentBrowserConfig" "claudeCodePermissions" "seedCodexConfig"];
      file = files disabled [".pi/agent/lsp.json" ".pi/agent/intercom/config.json" ".omo/omo.jsonc" ".factory/AGENTS.md"];
      secret = secrets disabled ["opencode_zen_api_key" "context7_api_key"];
      nodejs = hasPackage disabled pkgs.nodejs_24;
      evaluates = evaluates disabled;
    };
    expected = {
      activation = all false ["seedAgentBrowserConfig" "claudeCodePermissions" "seedCodexConfig"];
      file = all false [".pi/agent/lsp.json" ".pi/agent/intercom/config.json" ".omo/omo.jsonc" ".factory/AGENTS.md"];
      secret = all false ["opencode_zen_api_key" "context7_api_key"];
      nodejs = false;
      evaluates = true;
    };
  };
  # Master switch off overrides explicit child enables.
  testDisabledOverridesOptIn = {
    expr = {
      program = programs disabledWithOptIn ["claude-code" "github-copilot-cli" "opencode" "oh-my-pi"];
      file = files disabledWithOptIn [".factory/AGENTS.md" ".omo/omo.jsonc"];
    };
    expected = {
      program = all false ["claude-code" "github-copilot-cli" "opencode" "oh-my-pi"];
      file = all false [".factory/AGENTS.md" ".omo/omo.jsonc"];
    };
  };
  # Personal profile defaults: agy, claude-code, codex, pi on; copilot and rest off.
  testPersonalDefaults = {
    expr = {
      program = programs defaultPersonal (agents ++ ["mcp" "beads"]);
      file = files defaultPersonal [".factory/AGENTS.md" ".omo/omo.jsonc" ".pi/agent/lsp.json"];
      nodejs = hasPackage defaultPersonal pkgs.nodejs_24;
    };
    expected = {
      program = {
        "antigravity-cli" = true;
        "claude-code" = true;
        codex = true;
        "github-copilot-cli" = false;
        pi = true;
        opencode = false;
        "oh-my-pi" = false;
        mcp = true;
        beads = true;
      };
      file = {
        ".factory/AGENTS.md" = false;
        ".omo/omo.jsonc" = false;
        ".pi/agent/lsp.json" = true;
      };
      nodejs = true;
    };
  };
  # Work profile defaults: pi and copilot on; agy, claude-code, codex, and rest off.
  testWorkDefaults = {
    expr = {
      program = programs defaultWork agents;
      activation = activations defaultWork ["claudeCodePermissions" "seedCodexConfig"];
      file = files defaultWork [
        "/home/ai-tools-test/.copilot/copilot-instructions.md"
        "/home/ai-tools-test/.copilot/mcp-config.json"
        "/home/ai-tools-test/.copilot/config.json"
      ];
      evaluates = evaluates defaultWork;
    };
    expected = {
      program = {
        "antigravity-cli" = false;
        "claude-code" = false;
        codex = false;
        "github-copilot-cli" = true;
        pi = true;
        opencode = false;
        "oh-my-pi" = false;
      };
      activation = all false ["claudeCodePermissions" "seedCodexConfig"];
      file = {
        "/home/ai-tools-test/.copilot/copilot-instructions.md" = true;
        "/home/ai-tools-test/.copilot/mcp-config.json" = true;
        "/home/ai-tools-test/.copilot/config.json" = false;
      };
      evaluates = true;
    };
  };
  # Work profile can still override individual tool defaults.
  testWorkOverrides = {
    expr = programs workOverrides ["claude-code" "github-copilot-cli" "pi"];
    expected = {
      "claude-code" = true;
      "github-copilot-cli" = false;
      pi = true;
    };
  };
  # Selective disable: disabling agy/codex/pi leaves claude-code and shared nodejs_24 intact.
  testOnlyClaude = {
    expr = {
      program = programs onlyClaude ["antigravity-cli" "claude-code" "codex" "pi"];
      activation = activations onlyClaude ["seedCodexConfig"];
      file = files onlyClaude [".pi/agent/lsp.json" ".pi/agent/intercom/config.json"];
      secret = secrets onlyClaude ["opencode_zen_api_key"];
      nodejs = hasPackage onlyClaude pkgs.nodejs_24;
    };
    expected = {
      program = {
        "antigravity-cli" = false;
        "claude-code" = true;
        codex = false;
        pi = false;
      };
      activation = all false ["seedCodexConfig"];
      file = all false [".pi/agent/lsp.json" ".pi/agent/intercom/config.json"];
      secret = all false ["opencode_zen_api_key"];
      nodejs = true;
    };
  };
  # Disabling claude-code removes its activation hooks and session variables.
  testNoClaude = {
    expr = {
      program = programs noClaude ["claude-code" "codex"];
      activation = activations noClaude ["claudeCodePermissions" "claudeCodeDirenvHooks"];
      autoMemoryVariable = noClaude.home.sessionVariables ? CLAUDE_CODE_DISABLE_AUTO_MEMORY;
    };
    expected = {
      program = {
        "claude-code" = false;
        codex = true;
      };
      activation = all false ["claudeCodePermissions" "claudeCodeDirenvHooks"];
      autoMemoryVariable = false;
    };
  };
  testOpenCodeIcmSource = {
    expr = toString optInAll.xdg.configFile."opencode/plugins/icm.ts".source;
    expected = "${inputs.llm-agents.packages.${system}.icm.src}/plugins/opencode-icm.ts";
  };
  testBeuiProIsPersonalOnly = let
    hasCommand = cfg: builtins.any (package: lib.getName package == "with-beui-pro") cfg.home.packages;
    registersClaude = cfg: lib.hasInfix "mcp.beui.dev/pro/mcp" cfg.home.activation.claudeCodeBeuiPro.data;
    summary = cfg: {
      server = cfg.programs.mcp.servers ? beui-pro;
      secret = cfg.sops.secrets ? beui_pro_token;
      command = hasCommand cfg;
    };
  in {
    expr = {
      personal = summary defaultPersonal // {claude = registersClaude defaultPersonal;};
      work = summary defaultWork;
    };
    expected = {
      personal = {
        server = true;
        secret = true;
        command = true;
        claude = true;
      };
      work = {
        server = false;
        secret = false;
        command = false;
      };
    };
  };
  testGrok = let
    enabled = cfg: hasPackage cfg inputs.llm-agents.packages.${system}.grok;
    servers = cfg: builtins.fromJSON (builtins.unsafeDiscardStringContext cfg.home.file.".grok/hm-mcp.json".text);
  in {
    expr = {
      installed = map enabled [disabledWithOptIn defaultPersonal defaultWork workOverrides onlyClaude];
      personal = builtins.attrNames (servers defaultPersonal);
      work = builtins.attrNames (servers workOverrides);
      memory = defaultPersonal.home.file ? ".grok/skills/icm-recall";
    };
    expected = {
      installed = [false true false true false];
      personal = ["beui-pro" "context7" "icm" "linear"];
      work = ["context7" "icm"];
      memory = true;
    };
  };
  testSharedToolUsage = let
    guide = ../modules/home-manager/features/ai-tools/common/instructions/general/25-tool-usage.md;
    piGuide = ../modules/home-manager/features/ai-tools/pi/instructions/25-tool-usage.md;
    p = optInAll.programs;
    copies = text: builtins.length (lib.splitString (builtins.readFile guide) text) - 1;
    piCopies = text: builtins.length (lib.splitString (builtins.readFile piGuide) text) - 1;
  in {
    expr = {
      agy = copies p.antigravity-cli.context.GEMINI;
      claude = copies (builtins.readFile p.claude-code.rules."25-tool-usage");
      codex = copies p.codex.context;
      copilot = copies p.github-copilot-cli.context;
      factory = copies optInAll.home.file.".factory/AGENTS.md".text;
      grok = copies optInAll.home.file.".grok/AGENTS.md".text;
      omp = copies optInAll.home.file.".omp/agent/AGENTS.md".text;
      opencode = lib.count (path: toString path == toString guide) p.opencode.settings.instructions;
      pi = piCopies p.pi.context;
      piWork = piCopies defaultWork.programs.pi.context;
      piShared = copies p.pi.context + copies defaultWork.programs.pi.context;
    };
    expected = all 1 ["agy" "claude" "codex" "copilot" "factory" "grok" "omp" "opencode" "pi" "piWork"] // {piShared = 0;};
  };
  # Opt-in tools activate cleanly when enabled.
  testOptInAll = {
    expr = {
      program = programs optInAll ["github-copilot-cli" "opencode" "oh-my-pi"];
      file = files optInAll [".omo/omo.jsonc" ".factory/AGENTS.md"];
      secret = secrets optInAll ["openrouter_api_key"];
    };
    expected = {
      program = all true ["github-copilot-cli" "opencode" "oh-my-pi"];
      file = all true [".omo/omo.jsonc" ".factory/AGENTS.md"];
      secret = all true ["openrouter_api_key"];
    };
  };
  # Enabling ai-tools without aiProfile triggers the assertion.
  testMissingProfileIsRejected = {
    expr = evaluates missingProfile;
    expected = false;
  };
}
