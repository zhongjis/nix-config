{
  inputs,
  pkgs,
  lib,
  ...
}: let
  evaluate = packages: personal: settings:
    (inputs.home-manager.lib.homeManagerConfiguration {
      pkgs = packages;
      extraSpecialArgs = {
        inherit inputs;
        aiProfileHelpers.isPersonal = personal;
      };
      modules = [
        ../custom-home-manager-options/beads
        ../modules/home-manager/features/ai-tools/common/beads.nix
        ({lib, ...}: {
          options.sops.secrets = lib.mkOption {type = lib.types.attrs;};
          config = {
            sops.secrets.linear_api_key.path = "/run/secrets/test-linear";
            home = {
              username = "beads-test";
              homeDirectory = "/home/beads-test";
              stateVersion = "25.11";
            };
          };
        })
        settings
      ];
    }).config;
  disabled = evaluate pkgs false {};
  cli = evaluate pkgs false {programs.beads.enable = true;};
  enabled = {
    programs.beads = {
      enable = true;
      server.enable = true;
    };
  };
  linux = evaluate pkgs true enabled;
  darwin = evaluate inputs.nixpkgs.legacyPackages.aarch64-darwin false enabled;
  custom = evaluate pkgs false (enabled // {xdg.dataHome = "/home/beads-test/data";});
  service = linux.systemd.user.services.beads;
  bootstrap = builtins.head service.Service.ExecStart;
  agent = darwin.launchd.agents.beads.config;
  launch = builtins.elemAt agent.ProgramArguments 2;
  prime = builtins.readFile linux.home.file.beads-prime.source;
  primeLineCount = builtins.length (lib.splitString "\n" (lib.removeSuffix "\n" prime));
  has = needle: lib.hasInfix needle;
in {
  testDisabledAddsNothing = {
    expr = {
      service = disabled.systemd.user.services ? beads;
      primeFile = disabled.home.file ? beads-prime;
    };
    expected = {
      service = false;
      primeFile = false;
    };
  };
  testCliOnlyAddsNoServer = {
    expr = {
      beadsDir = cli.home.sessionVariables ? BEADS_DIR;
      primeFile = cli.home.file ? beads-prime;
      service = cli.systemd.user.services ? beads;
    };
    expected = {
      beadsDir = false;
      primeFile = false;
      service = false;
    };
  };
  testSessionVariables = {
    expr = {
      inherit (linux.home.sessionVariables) BEADS_DIR BEADS_DOLT_SHARED_SERVER LINEAR_TEAM_ID;
    };
    expected = {
      BEADS_DIR = "/home/beads-test/.local/share/beads/global/.beads";
      BEADS_DOLT_SHARED_SERVER = "1";
      LINEAR_TEAM_ID = "bfeea957-f57b-4c82-afd7-1b3eca55fd0e";
    };
  };
  testLinearKeyComesFromSecretFile = {
    expr = {
      exportsKey = has "LINEAR_API_KEY=" linux.home.sessionVariablesExtra;
      readsSecret = has "/run/secrets/test-linear" linux.home.sessionVariablesExtra;
    };
    expected = {
      exportsKey = true;
      readsSecret = true;
    };
  };
  testNonPersonalProfileHasNoLinearTeam = {
    expr = darwin.home.sessionVariables ? LINEAR_TEAM_ID;
    expected = false;
  };
  testLinearStateMap = {
    expr = lib.genAttrs ["started" "completed" "canceled"] (state: linux.programs.beads.settings."linear.state_map.${state}");
    expected = {
      started = "open";
      completed = "closed";
      canceled = "closed";
    };
  };
  testSystemdService = {
    expr = {
      type = service.Service.Type;
      remainAfterExit = service.Service.RemainAfterExit;
      restarts = service.Service ? Restart;
      workingDirectory = service.Service.WorkingDirectory;
      wantedBy = service.Install.WantedBy;
      stopsDolt = has "dolt stop" service.Service.ExecStop;
    };
    expected = {
      type = "oneshot";
      remainAfterExit = true;
      restarts = false;
      workingDirectory = "/home/beads-test/.local/share/beads/global";
      wantedBy = ["default.target"];
      stopsDolt = true;
    };
  };
  testBootstrapScript = {
    expr = {
      touchesConfig = has "touch \"$BEADS_DIR/config.yaml\"" bootstrap.text;
      startsDolt = has "dolt start" bootstrap.text;
      initsSharedServer = has "init --shared-server --database global --init-if-missing" bootstrap.text;
    };
    expected = {
      touchesConfig = true;
      startsDolt = true;
      initsSharedServer = true;
    };
  };
  testLaunchdAgent = {
    expr = {
      runAtLoad = agent.RunAtLoad;
      keepAlive = agent.KeepAlive;
      beadsDirMatchesSession = agent.EnvironmentVariables.BEADS_DIR == darwin.home.sessionVariables.BEADS_DIR;
      sharedServer = agent.EnvironmentVariables.BEADS_DOLT_SHARED_SERVER;
      argumentCount = builtins.length agent.ProgramArguments;
      shellFlag = builtins.elemAt agent.ProgramArguments 1;
      startsBeads = has "beads-start" launch;
      stopsDolt = has "dolt stop" launch;
      trapsSignals = has "TERM INT" launch;
    };
    expected = {
      runAtLoad = true;
      keepAlive = false;
      beadsDirMatchesSession = true;
      sharedServer = "1";
      argumentCount = 3;
      shellFlag = "-c";
      startsBeads = true;
      stopsDolt = true;
      trapsSignals = true;
    };
  };
  testPrimeFile = {
    expr = {
      lineCountInRange = primeLineCount >= 40 && primeLineCount <= 60;
      target = "${linux.home.homeDirectory}/${linux.home.file.beads-prime.target}";
      sameOnDarwin = darwin.home.file.beads-prime.source == linux.home.file.beads-prime.source;
      mentionsHerdr = has "herdr" (lib.toLower prime);
      mentionsOrchestration = has "orchestration" (lib.toLower prime);
      forbidsDoltPush = has "Never run `bd dolt push`" prime;
    };
    expected = {
      lineCountInRange = true;
      target = "${linux.home.sessionVariables.BEADS_DIR}/PRIME.md";
      sameOnDarwin = true;
      mentionsHerdr = false;
      mentionsOrchestration = false;
      forbidsDoltPush = true;
    };
  };
  testCustomDataHome = {
    expr = custom.home.sessionVariables.BEADS_DIR;
    expected = "/home/beads-test/data/beads/global/.beads";
  };
  testActivationEvaluates = {
    expr = {
      linux = builtins.isString linux.home.activationPackage.drvPath;
      darwin = builtins.isString darwin.home.activationPackage.drvPath;
    };
    expected = {
      linux = true;
      darwin = true;
    };
  };
}
