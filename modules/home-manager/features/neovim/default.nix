{
  pkgs,
  config,
  inputs,
  ...
}: {
  imports = [
    inputs.nvf.homeModules.default
  ];

  programs.nvf = {
    enable = true;
    settings = ./nvf;
  };

  home.sessionVariables = {
    EDITOR = "nvim";
  };
}
