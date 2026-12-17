{
  inputs,
  self,
  lib,
  ...
}: let
  # Every tests/<name>.nix becomes checks.<system>.<name>. The file shape is described under TESTS in AGENTS.md.
  testNames =
    map (lib.removeSuffix ".nix")
    (builtins.attrNames (lib.filterAttrs (name: type: type == "regular" && lib.hasSuffix ".nix" name) (builtins.readDir ../tests)));

  # Profiles that every system evaluates, so a change made on one host cannot silently break the other.
  profiles =
    lib.mapAttrs' (name: home: lib.nameValuePair "home-${lib.replaceStrings ["@"] ["-"] name}" home.activationPackage) self.homeConfigurations
    // lib.mapAttrs' (name: host: lib.nameValuePair "darwin-${name}" host.system) self.darwinConfigurations;
in {
  perSystem = {
    pkgs,
    system,
    ...
  }: let
    tests =
      lib.filterAttrs (_: test: builtins.elem system (test.systems or [system])) (lib.genAttrs testNames (name:
          import (../tests + "/${name}.nix") {inherit inputs self pkgs lib system;}));

    mkTestCheck = name: test:
      builtins.seq
      (lib.debug.throwTestFailures {failures = lib.debug.runTests test;})
      (test.build or (pkgs.runCommand "test-${name}" {} "touch $out"));

    # Evaluates the profile without building it: the derivation path is kept as plain text.
    mkProfileCheck = name: profile:
      pkgs.runCommand "profile-${lib.strings.sanitizeDerivationName name}" {
        profile = builtins.unsafeDiscardStringContext profile.drvPath;
      } "touch $out";
  in {
    checks = lib.mapAttrs mkTestCheck tests // lib.mapAttrs mkProfileCheck profiles;
  };
}
