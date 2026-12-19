{inputs, ...}: {
  imports = [
    ../../shared/stylix-common.nix
    inputs.stylix.nixosModules.stylix
  ];
  stylix.targets = {
    plymouth.enable = false;
  };
}
