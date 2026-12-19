{
  self,
  pkgs,
  lib,
  ...
}: let
  nvfPlugins = self + "/modules/home-manager/features/neovim/nvf/plugins";
  nvfImports =
    (import (nvfPlugins + "/default.nix") {
      config = null;
      pkgs = null;
    }).imports;
  nvfPluginFiles = builtins.attrNames (lib.filterAttrs
    (name: type: name != "default.nix" && (type == "directory" || lib.hasSuffix ".nix" name))
    (builtins.readDir nvfPlugins));
in {
  # A plugin file under nvf/plugins/ has no effect until nvf/plugins/default.nix imports it.
  testEveryNvfPluginImported = {
    expr = lib.sort lib.lessThan (map baseNameOf nvfImports);
    expected = nvfPluginFiles;
  };

  build =
    pkgs.runCommand "repo-conventions" {
      nativeBuildInputs = [pkgs.ripgrep pkgs.findutils];
    }
    /*
    bash
    */
    ''
      cd ${self}
      status=0

      if rg -n '"(x86_64|aarch64)-(linux|darwin)"' -g '*.nix' modules custom-home-manager-options overlays lib; then
        echo 'FAIL: hardcoded system above; use pkgs.stdenv.hostPlatform (systems belong in flake.nix, flake-parts/, hosts/, or package meta.platforms)'
        status=1
      fi

      if rg -nU '(imports\s*=\s*\[[^\]]*[\s\[]|\bimport\s+)/[A-Za-z]' -g '*.nix' .; then
        echo 'FAIL: absolute import path above; use a relative path such as ../../modules/x'
        status=1
      fi

      if find modules custom-home-manager-options hosts lib overlays packages tests templates \
        \( -type d -o -name '*.nix' \) -name '*[A-Z_]*' | grep .; then
        echo 'FAIL: rename the paths above to kebab-case'
        status=1
      fi

      [ "$status" -eq 0 ] && touch "$out"
      exit "$status"
    '';
}
