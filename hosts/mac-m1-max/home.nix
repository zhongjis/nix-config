{
  lib,
  pkgs,
  inputs,
  ...
}: {
  imports =
    [
      ../../modules/home-manager
      ../../modules/home-manager-darwin
    ]
    ++ inputs.nix-config-private.homeModules.zshen-nix-config-private;

  zshen-private-flake.adobe-marketo-flex.enable = true;
  zshen-private-flake.adobe-slack-mcp.enable = true;

  # Enable sops-nix secrets (you have the age key at ~/.config/sops/age/keys.txt)
  zshen-private-flake.enableSecrets = true;

  myHomeManager.bundles = {
    general.enable = true;
    python.enable = true;
    darwin.enable = true;
  };
  myHomeManager.aiProfile = "work";
  programs.icm.daemon.enable = true;
  myHomeManager.obsidian.enable = true;
  myHomeManager.secretspec.enable = true;
  myHomeManager.services.open-design.enable = true;

  home.username = "zshen";
  home.homeDirectory = lib.mkForce "/Users/zshen";
  home.stateVersion = "23.11"; # Please read the comment before changing.
  home.packages = with pkgs; [];
  home.file = {};
}
