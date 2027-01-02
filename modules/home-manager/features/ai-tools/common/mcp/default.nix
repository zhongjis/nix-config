{
  config,
  lib,
  inputs,
  pkgs,
  aiProfileHelpers,
  ...
}: let
  sopsFile = inputs.self + "/secrets/ai-tokens.yaml";
  secretPath_context7 = config.sops.secrets.context7_api_key.path;
  secretPath_exa = config.sops.secrets.exa_api_key.path;
  secretPath_linear = config.sops.secrets.linear_api_key.path;
  secretPath_beuiPro = config.sops.secrets.beui_pro_token.path;

  # The license covers one developer. Only the process started here gets the key.
  withBeuiPro = pkgs.writeShellScriptBin "with-beui-pro" ''
    if (($# == 0)); then
      echo "usage: with-beui-pro <command> [args...]" >&2
      exit 2
    fi
    if [[ ! -r "${secretPath_beuiPro}" ]]; then
      echo "with-beui-pro: key file is not readable: ${secretPath_beuiPro}" >&2
      exit 1
    fi
    BEUI_PRO_TOKEN="$(<"${secretPath_beuiPro}")" exec "$@"
  '';

  # MCPs available to all profiles
  commonMcps = {
    # Credentialed servers read their sops secret at launch, so they work in
    # shells and GUI-launched apps alike without exporting secrets globally.
    context7 = {
      command = lib.getExe (pkgs.writeShellScriptBin "context7-mcp" ''
        CONTEXT7_API_KEY="$(<"${secretPath_context7}")" \
          exec ${lib.getExe pkgs.context7-mcp} "$@"
      '');
    };
  };

  # MCPs only for work profile
  workMcps = {
  };

  # MCPs only for personal profile
  personalMcps = {
    # mcp-proxy sends API_ACCESS_TOKEN as `Authorization: Bearer`.
    linear = {
      command = lib.getExe (pkgs.writeShellScriptBin "linear-mcp" ''
        API_ACCESS_TOKEN="$(<"${secretPath_linear}")" \
          exec ${lib.getExe pkgs.mcp-proxy} --transport streamablehttp "$@"
      '');
      args = ["https://mcp.linear.app/mcp"];
    };
    beui-pro = {
      command = lib.getExe (pkgs.writeShellScriptBin "beui-pro-mcp" ''
        exec ${lib.getExe withBeuiPro} ${pkgs.runtimeShell} -c '
          API_ACCESS_TOKEN="$BEUI_PRO_TOKEN"
          unset BEUI_PRO_TOKEN
          export API_ACCESS_TOKEN
          exec "$@"
        ' beui-pro-mcp ${lib.getExe pkgs.mcp-proxy} --transport streamablehttp "$@"
      '');
      args = ["https://mcp.beui.dev/pro/mcp"];
    };
  };
in {
  config = lib.mkIf config.myHomeManager.ai-tools.enable {
    sops.secrets.context7_api_key = {
      inherit sopsFile;
    };
    sops.secrets.exa_api_key = {
      inherit sopsFile;
    };
    sops.secrets.linear_api_key = lib.mkIf aiProfileHelpers.isPersonal {
      inherit sopsFile;
    };
    sops.secrets.beui_pro_token = lib.mkIf aiProfileHelpers.isPersonal {
      inherit sopsFile;
    };
    home.packages = lib.optional aiProfileHelpers.isPersonal withBeuiPro;

    #
    #     if [[ -r "${secretPath_exa}" ]]; then
    #       export EXA_API_KEY="$(<"${secretPath_exa}")"
    #     fi

    programs.mcp = {
      enable = true;
      servers =
        commonMcps
        // lib.optionalAttrs aiProfileHelpers.isWork workMcps
        // lib.optionalAttrs aiProfileHelpers.isPersonal personalMcps;
    };
  };
}
