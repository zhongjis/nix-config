{
  inputs,
  pkgs,
  lib,
  ...
}: let
  evaluate = packages: settings:
    (inputs.home-manager.lib.homeManagerConfiguration {
      pkgs = packages;
      extraSpecialArgs = {inherit inputs;};
      modules = [
        ../custom-home-manager-options/codex
        ../custom-home-manager-options/icm
        ({lib, ...}: {
          # The ICM module contributes these values to the custom Pi module.
          options.programs.pi = {
            context = lib.mkOption {
              type = lib.types.lines;
              default = "";
            };
            skills = lib.mkOption {
              type = lib.types.attrsOf lib.types.path;
              default = {};
            };
            mcpServers = lib.mkOption {
              type = lib.types.attrsOf lib.types.anything;
              default = {};
            };
          };
          config.home = {
            username = "icm-test";
            homeDirectory = "/home/icm-test";
            stateVersion = "25.11";
          };
        })
        settings
      ];
    }).config;
  disabled = evaluate pkgs {};
  daemon = evaluate pkgs {programs.icm.daemon.enable = true;};
  integrated = evaluate pkgs {
    programs.claude-code.icm.enable = true;
    programs.codex.icm.enable = true;
    programs.pi.icm.enable = true;
    programs.antigravity-cli.icm.enable = true;
    programs.icm.daemon.enable = true;
  };
  standaloneIntegration = evaluate pkgs {
    programs.claude-code.icm.enable = true;
    programs.codex.icm.enable = true;
    programs.pi.icm.enable = true;
    programs.antigravity-cli.icm.enable = true;
  };
  custom = evaluate pkgs {
    programs.icm = {
      daemon = {
        enable = true;
        address = "[::1]:19876";
      };
      package = pkgs.hello;
      settings.store.path = "/home/icm-test/memories.db";
    };
  };
  relative = evaluate pkgs {
    programs.icm = {
      daemon.enable = true;
      settings.store.path = ".icm/project.db";
    };
  };
  empty = evaluate pkgs {
    programs.icm = {
      daemon.enable = true;
      settings.store.path = "";
    };
    xdg.dataHome = "/home/icm-test/data";
  };
  descriptor = config: builtins.fromJSON config.xdg.configFile."icm/daemon.json".text;
  darwinPkgs = inputs.nixpkgs.legacyPackages.aarch64-darwin;
  darwin = evaluate darwinPkgs {programs.icm.daemon.enable = true;};
  darwinDisabled = evaluate darwinPkgs {};
  missingPackage = evaluate pkgs {
    programs.icm = {
      daemon.enable = true;
      package = null;
    };
  };
  remote = evaluate pkgs {programs.icm.daemon.address = "0.0.0.0:9876";};
  expectedPackage = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.icm;
  darwinExpectedPackage = inputs.llm-agents.packages.aarch64-darwin.icm;
  service = daemon.systemd.user.services.icm;
  pruneService = daemon.systemd.user.services.icm-prune;
  hasPackage = config: package:
    builtins.any (installed: installed.drvPath == package.drvPath) config.home.packages;
  fails = value: !(builtins.tryEval value).success;
  dbPath = "/home/icm-test/.local/share/icm/memories.db";
  stdioServer = config: {
    command = "${config.home.profileDirectory}/bin/icm";
    args = ["serve" "--compact"];
  };
in {
  testDisabledAddsNothing = {
    expr = {
      service = disabled.systemd.user.services ? icm;
      pruneService = disabled.systemd.user.services ? icm-prune;
      configFile = disabled.home.file ? "icm/config.toml";
      descriptor = disabled.xdg.configFile ? "icm/daemon.json";
      package = hasPackage disabled expectedPackage;
    };
    expected = {
      service = false;
      pruneService = false;
      configFile = false;
      descriptor = false;
      package = false;
    };
  };
  testDaemonPackage = {
    expr = {
      isDefault = daemon.programs.icm.package.drvPath == expectedPackage.drvPath;
      installed = hasPackage daemon expectedPackage;
    };
    expected = {
      isDefault = true;
      installed = true;
    };
  };
  testDaemonSettingsEmpty = {
    expr = daemon.programs.icm.settings;
    expected = {};
  };
  testDaemonConfigFileManaged = {
    expr = daemon.home.file."icm/config.toml".source != null;
    expected = true;
  };
  testDaemonDescriptor = {
    expr = descriptor daemon;
    expected = {
      url = "http://127.0.0.1:9876/mcp";
      database = dbPath;
    };
  };
  testDaemonDescriptorPath = {
    expr = "${daemon.home.homeDirectory}/${daemon.xdg.configFile."icm/daemon.json".target}";
    expected = "${daemon.xdg.configHome}/icm/daemon.json";
  };
  testDaemonService = {
    expr = {
      execStart = service.Service.ExecStart;
      workingDirectory = service.Service.WorkingDirectory;
      restart = service.Service.Restart;
      restartSec = service.Service.RestartSec;
      after = service.Unit.After;
      wantedBy = service.Install.WantedBy;
    };
    expected = {
      execStart = ["${lib.getExe expectedPackage} --db ${dbPath} serve --compact --http 127.0.0.1:9876"];
      workingDirectory = daemon.home.homeDirectory;
      restart = "on-failure";
      restartSec = "5s";
      after = ["network.target"];
      wantedBy = ["default.target"];
    };
  };
  testPruneService = {
    expr = {
      execStart = pruneService.Service.ExecStart;
      timer = daemon.systemd.user.timers ? icm-prune;
    };
    expected = {
      execStart = ["${lib.getExe expectedPackage} --db ${dbPath} --no-embeddings prune --threshold 0.3"];
      timer = true;
    };
  };
  testIntegratedSettings = {
    expr = {
      inherit (integrated.programs.icm.settings) extraction;
      keepBackups = integrated.programs.icm.settings.store.backup.keep_backups;
      embeddingModel = integrated.programs.icm.settings.embeddings.model;
    };
    expected = {
      extraction = {
        store_raw = false;
        summarizer.provider = "auto";
      };
      keepBackups = 2;
      embeddingModel = "intfloat/multilingual-e5-base";
    };
  };
  testIntegratedMcpServersUseDaemon = {
    expr = {
      agy = integrated.programs.antigravity-cli.mcpServers.icm;
      codex = integrated.programs.codex.seedSettings.mcp_servers.icm;
      pi = integrated.programs.pi.mcpServers.icm;
    };
    expected = {
      agy = {url = "http://127.0.0.1:9876/mcp";};
      codex = {
        enabled = true;
        url = "http://127.0.0.1:9876/mcp";
      };
      pi = {
        command = "${integrated.home.profileDirectory}/bin/icm";
        args = ["serve" "--compact" "--http-proxy" "http://127.0.0.1:9876"];
      };
    };
  };
  testIntegratedRulesAndSkills = {
    expr = {
      claudeRule = integrated.programs.claude-code.rules ? icm;
      claudeRecall = integrated.programs.claude-code.skills ? icm-recall;
      claudeRemember = integrated.programs.claude-code.skills ? icm-remember;
      codexRecall = integrated.programs.codex.skills ? icm-recall;
      codexRemember = integrated.programs.codex.skills ? icm-remember;
      piRecall = integrated.programs.pi.skills ? icm-recall;
      agyRecall = integrated.programs.antigravity-cli.skills ? icm-recall;
    };
    expected = {
      claudeRule = true;
      claudeRecall = true;
      claudeRemember = true;
      codexRecall = true;
      codexRemember = true;
      piRecall = true;
      agyRecall = true;
    };
  };
  testStandaloneMatchesIntegratedSettings = {
    expr = standaloneIntegration.programs.icm.settings;
    expected = integrated.programs.icm.settings;
  };
  testStandaloneHasNoDaemon = {
    expr = {
      package = hasPackage standaloneIntegration expectedPackage;
      configFile = standaloneIntegration.home.file."icm/config.toml".source != null;
      service = standaloneIntegration.systemd.user.services ? icm;
      pruneService = standaloneIntegration.systemd.user.services ? icm-prune;
      descriptor = standaloneIntegration.xdg.configFile ? "icm/daemon.json";
    };
    expected = {
      package = true;
      configFile = true;
      service = false;
      pruneService = true;
      descriptor = false;
    };
  };
  testStandaloneMcpServersUseStdio = {
    expr = {
      agy = standaloneIntegration.programs.antigravity-cli.mcpServers.icm;
      codex = standaloneIntegration.programs.codex.seedSettings.mcp_servers.icm;
      pi = standaloneIntegration.programs.pi.mcpServers.icm;
    };
    expected = {
      agy = stdioServer standaloneIntegration;
      codex = {enabled = true;} // stdioServer standaloneIntegration;
      pi = stdioServer standaloneIntegration;
    };
  };
  testCustomAddressPackageAndPath = {
    expr = {
      descriptor = descriptor custom;
      execStart = custom.systemd.user.services.icm.Service.ExecStart;
      storePath = custom.programs.icm.settings.store.path;
    };
    expected = {
      descriptor = {
        url = "http://[::1]:19876/mcp";
        database = "/home/icm-test/memories.db";
      };
      execStart = ["${lib.getExe pkgs.hello} --db /home/icm-test/memories.db serve --compact --http '[::1]:19876'"];
      storePath = "/home/icm-test/memories.db";
    };
  };
  testRelativeStorePathResolvesAgainstHome = {
    expr = {
      database = (descriptor relative).database;
      execStart = relative.systemd.user.services.icm.Service.ExecStart;
      storePath = relative.programs.icm.settings.store.path;
    };
    expected = {
      database = "/home/icm-test/.icm/project.db";
      execStart = ["${lib.getExe expectedPackage} --db /home/icm-test/.icm/project.db serve --compact --http 127.0.0.1:9876"];
      storePath = ".icm/project.db";
    };
  };
  testEmptyStorePathUsesDataHome = {
    expr = {
      database = (descriptor empty).database;
      execStart = empty.systemd.user.services.icm.Service.ExecStart;
      storePath = empty.programs.icm.settings.store.path;
    };
    expected = {
      database = "/home/icm-test/data/icm/memories.db";
      execStart = ["${lib.getExe expectedPackage} --db /home/icm-test/data/icm/memories.db serve --compact --http 127.0.0.1:9876"];
      storePath = "";
    };
  };
  testDarwinLaunchdAgents = {
    expr = {
      daemon = darwin.launchd.agents.icm.enable;
      programArguments = darwin.launchd.agents.icm.config.ProgramArguments;
      prune = darwin.launchd.agents.icm-prune.enable;
      database = (descriptor darwin).database;
    };
    expected = {
      daemon = true;
      programArguments = [
        (lib.getExe darwinExpectedPackage)
        "--db"
        "/home/icm-test/Library/Application Support/dev.icm.icm/memories.db"
        "serve"
        "--compact"
        "--http"
        "127.0.0.1:9876"
      ];
      prune = true;
      database = "/home/icm-test/Library/Application Support/dev.icm.icm/memories.db";
    };
  };
  testDarwinDisabledAddsNothing = {
    expr = {
      daemon = darwinDisabled.launchd.agents ? icm;
      prune = darwinDisabled.launchd.agents ? icm-prune;
      settings = darwinDisabled.programs.icm.settings;
      descriptor = darwinDisabled.xdg.configFile ? "icm/daemon.json";
    };
    expected = {
      daemon = false;
      prune = false;
      settings = {};
      descriptor = false;
    };
  };
  testNullPackageIsRejected = {
    expr = fails missingPackage.home.activationPackage.drvPath;
    expected = true;
  };
  testNonLoopbackAddressIsRejected = {
    expr = fails remote.programs.icm.daemon.address;
    expected = true;
  };
}
