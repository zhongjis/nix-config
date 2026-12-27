{
  self,
  pkgs,
  lib,
  ...
}: let
  config = self.homeConfigurations."zshen@framework-16".config;
  inherit (config.systemd.user.services) cliproxyapi cpa-usage-keeper;
  activation = config.home.activation.rotateCliProxyApiKey;
  initialize = lib.removeSuffix " --service" cliproxyapi.Service.ExecStartPre;
  secret = config.sops.secrets.cliproxyapi_management_key.path;
  state = "${config.xdg.stateHome}/cliproxyapi";
in {
  systems = ["x86_64-linux"];

  testProxySecretDependencies = {
    expr = map (service: {
      wants = builtins.elem "sops-nix.service" service.Unit.Wants;
      after = builtins.elem "sops-nix.service" service.Unit.After;
      requires = service.Unit.Requires or [];
    }) [cliproxyapi cpa-usage-keeper];
    expected = [
      {
        wants = true;
        after = true;
        requires = [];
      }
      {
        wants = true;
        after = true;
        requires = ["cliproxyapi.service"];
      }
    ];
  };

  build = pkgs.runCommand "test-cliproxyapi" {} ''
    substitute ${initialize} initialize \
      --replace-fail '${secret}' "$PWD/key" \
      --replace-fail '${state}' "$PWD/state"
    chmod +x initialize
    substitute ${pkgs.writeText "rotate-key" activation.data} rotate \
      --replace-fail '${secret}' "$PWD/key" \
      --replace-fail '${state}' "$PWD/state" \
      --replace-fail '${pkgs.systemd}/bin/systemctl' systemctl

    run() { "$@"; }
    systemctl() {
      case "$*" in
        '--user is-active --quiet cliproxyapi.service') return 0 ;;
        '--user restart cliproxyapi.service')
          echo restart >> restarts
          ./initialize --service
          ;;
        *) exit 1 ;;
      esac
    }

    if ./initialize --service; then exit 1; fi
    test ! -e state/config.yaml
    echo first > key
    ./initialize --service
    grep -qx 'shutdown-timeout: 15' state/config.yaml
    sha256sum state/api-keys/* > clients
    source rotate
    test ! -e restarts
    echo second > key
    ./initialize
    source rotate
    source rotate
    test "$(cat restarts)" = restart
    sha256sum --check clients
    touch "$out"
  '';
}
