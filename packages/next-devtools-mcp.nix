{
  pkgs,
  lib,
}: let
  pname = "next-devtools-mcp";
  version = "0.4.2";
  pnpm = pkgs.pnpm_12;

  src = pkgs.fetchFromGitHub {
    owner = "vercel";
    repo = "next-devtools-mcp";
    rev = "v${version}";
    hash = "sha256-JcuZw1IFFJdhNN+28ELXdVZpDWaTIbLKt1lKwhvfbNw=";
  };
in
  pkgs.stdenv.mkDerivation {
    inherit pname version src;

    pnpmDeps = pkgs.fetchPnpmDeps {
      inherit pname version src pnpm;
      fetcherVersion = 5;
      hash = "sha256-btWpRzl3B6MeSsOBrdQ7CjGwwU3knNDnyUCXpQLRi+M=";
    };

    nativeBuildInputs = [
      pkgs.nodejs_24
      pkgs.makeWrapper
      pnpm
      pkgs.pnpmConfigHook
    ];

    buildPhase = ''
      runHook preBuild

      pnpm run build

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      mkdir -p $out/lib/node_modules/${pname} $out/bin
      cp -r dist node_modules package.json $out/lib/node_modules/${pname}/
      makeWrapper ${pkgs.nodejs_24}/bin/node $out/bin/next-devtools-mcp \
        --add-flags $out/lib/node_modules/${pname}/dist/index.js

      runHook postInstall
    '';

    passthru.updateScript = pkgs.nix-update-script {extraArgs = ["--flake"];};

    meta = {
      description = "Next.js development tools MCP server with stdio transport";
      homepage = "https://github.com/vercel/next-devtools-mcp";
      license = lib.licenses.mit;
      mainProgram = "next-devtools-mcp";
      platforms = lib.platforms.unix;
    };
  }
