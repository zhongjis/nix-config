{self, ...}: let
  host = self.nixosConfigurations.framework-16;
  inherit (host) config pkgs;
in {
  systems = ["x86_64-linux"];
  build =
    pkgs.runCommand "hyprland-graphics-regression" {
      nativeBuildInputs = [pkgs.python3];
    }
    /*
    bash
    */
    ''
      python -c 'import ctypes; ctypes.CDLL("${config.hardware.graphics.package}/lib/gbm/dri_gbm.so")'
      echo 'PASS: system GBM backend loads with the host libc'
      touch "$out"
    '';
}
