# NIX CONFIG

NixOS/nix-darwin flake repo for two hosts, Home Manager profiles, custom packages, and AI tooling.

## RELATED PRIVATE REPO

This **public** repo consumes a sibling **private** repo as a flake input:

- Path: `~/personal/nix-config-private` — GitHub `zhongjis/nix-config-private` (**private, never public**).
- Holds work-related and private configurations (work modules + sops secrets) that must not be exposed publicly. Same flake-parts/auto-discovery layout as this repo.
- Wired via `inputs.nix-config-private` (`flake.nix`); consumed in host configs, e.g. `hosts/mac-m1-max/home.nix`. Option namespaces there: `zshen-private-flake.*`, `myPrivate.bundles.*`.

When working here, also consider the private repo:

- Changing shared module APIs, option names, or overlay outputs can break the private repo. Check `~/personal/nix-config-private` before such changes.
- `nix flake check` pulls the private input over SSH; failures may originate there.

**PUBLIC/PRIVATE BOUNDARY (BLOCKING):**

- This repo is PUBLIC on GitHub. NEVER copy secrets, decrypted sops content, work-internal names, hostnames, credentials, or any private-repo content into this repo.
- Keep work-related and private logic in `nix-config-private`; reference it via the flake input — do not inline it here.
- Do not add comments/examples/docs here that reveal private or work details.

## COMMANDS

Run from the repo root:

- `nh home switch .` — apply Home Manager / user config changes (`modules/home-manager*`, `custom-home-manager-options`, `programs.pi`)
- `nh os switch .` — apply NixOS system changes
- `nh darwin switch .` — apply nix-darwin system changes
- `nix flake check` — run every check: all tests plus an evaluation of each host profile
- `nix build --no-link .#checks.x86_64-linux.<name>` — run one check (`<name>` is a file in `tests/`, or a `home-*` / `darwin-*` profile)
- `nix build .#neovim`
- `nix build .#helium`
- `nix develop ./templates/nodejs26`
- `nix develop ./templates/java8`
- `nh search <query>`

## WHERE TO LOOK

| Task                              | Location                                                                         | Notes                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Change root flake/module behavior | `flake.nix`, `flake-parts/`, `lib/`                                              | Start with `flake.nix`; module plumbing and auto-discovery helpers live under `flake-parts/` and `lib/` |
| Add NixOS system feature          | `modules/nixos/features/`                                                        | Auto-discovered, gets `myNixOS.{name}.enable`                                                           |
| Add cross-platform HM feature     | `modules/home-manager/features/`                                                 | See `modules/home-manager/AGENTS.md`                                                                    |
| Add Linux desktop HM feature      | `modules/home-manager-linux/features/` or `modules/home-manager-linux/services/` | See `modules/home-manager-linux/AGENTS.md`                                                              |
| Add Darwin system feature         | `modules/darwin/features/`                                                       | See `modules/darwin/AGENTS.md`                                                                          |
| Add AI skill                      | Sibling `agent-skills/skills/` catalog                                            | See `modules/home-manager/features/ai-tools/AGENTS.md`                                                  |
| Add neovim plugin                 | `modules/home-manager/features/neovim/nvf/plugins/`                              | See `modules/home-manager/features/neovim/AGENTS.md`                                                    |
| Add custom package                | `packages/`                                                                      | See nix-package-creator skill                                                                           |
| Add dev template                  | `templates/` + register in `flake-parts/templates.nix`                           |                                                                                                         |
| Add host                          | `hosts/{name}/`                                                                  | `configuration.nix` + `home.nix`; NixOS hosts also carry `hardware-configuration.nix`                   |
| Modify overlays                   | `overlays/default.nix`                                                           | `modifications` for overrides, `stable-packages` for stable channel                                     |
| Edit secrets                      | `secrets/`                                                                       | Use `nix run nixpkgs#sops -- secrets.yaml`                                                              |
| Update inputs                     | `scripts/update-*-inputs.sh` or `nix run github:zhongjis/nix-update-input`       |                                                                                                         |

## TESTS

- Every `tests/<name>.nix` is auto-discovered as `checks.<system>.<name>` by [the check harness](flake-parts/checks.nix). Do not hand-register it; `git add` a new file so the flake sees it.
- A test file is a function `{inputs, self, pkgs, lib, system, ...}:` that returns an attrset:
  - `test<Name> = { expr = <value>; expected = <value>; };` — one named case. A failure prints the name, the expected value, and the result.
  - `build = <derivation>;` — optional; for behavior that must run, such as a script. The check builds it.
  - `systems = ["x86_64-linux"];` — optional; limits the check to those systems.
- Read the flake through `self` and `inputs`. Never call `builtins.getFlake` on the repo.
- Test a module with a small `homeManagerConfiguration` that imports only that module ([example](tests/icm.nix)). Read a real host profile through `self.homeConfigurations` only when the test is about that host.
- `home-*` and `darwin-*` checks evaluate each host profile without building it, on every system.

## GOTCHAS

- Modules are auto-discovered. Add the `.nix` file in the correct subtree and enable the generated option; do not hand-register it.
- Use relative imports in Nix modules, never absolute paths.
- Do not hardcode architecture; use `pkgs.stdenv.hostPlatform`.
- `system.stateVersion` and `home.stateVersion` are host-owned migration boundaries; check the host before changing them.
- Home Manager-owned changes (including Pi settings under `programs.pi`) require `nh home switch .`, not `nh os switch .` or `nh darwin switch .`.
- Edit secrets with `nix run nixpkgs#sops -- secrets.yaml`; the age key lives at `~/.config/sops/age/keys.txt`.
- Verify changes with the smallest relevant check (see TESTS). Run `nix flake check` only when broader flake validation is warranted.

## ICM HOME MANAGER

- [The ICM custom module](custom-home-manager-options/icm/default.nix) owns shared agent MCP/rules/skills/read-hook configuration, daily pruning (`icm-prune`), and the shared HTTP/MCP user daemon (`systemd` on Linux, `launchd` on macOS); its default package comes from `inputs.llm-agents`.
- The loopback-only daemon runs `serve --compact --http` and publishes `$XDG_CONFIG_HOME/icm/daemon.json` with its MCP URL and absolute database path, matching service `--db`. Nonempty `settings.store.path` resolves against home; otherwise it uses the platform default (`$XDG_DATA_HOME/icm/memories.db` on Linux, `~/Library/Application Support/dev.icm.icm/memories.db` on macOS). [Framework home](hosts/framework-16/home.nix) and [Mac home](hosts/mac-m1-max/home.nix) enable it.
- Claude Code, Codex, and Antigravity connect directly over Streamable HTTP MCP (`http://127.0.0.1:9876/mcp`); Pi connects via stdio `icm serve --compact --http-proxy`. Read hooks (`SessionStart`, `UserPromptSubmit`) pass `--no-embeddings`; noisy `PostToolUse` scraping is off.
- Verify module configuration without activation: `nix build --no-link .#checks.x86_64-linux.icm` ([regression check](tests/icm.nix)).
- Migrating a host's icm database to the `intfloat/multilingual-e5-base` embedding model: follow the user-invoked [`icm-migrate` skill](.agents/skills/icm-migrate/SKILL.md).

- Beads: [module](custom-home-manager-options/beads), [eval check](tests/beads.nix), and [operations guide](docs/guides/beads.md) own the global shared database and login service.

## MODULE SYSTEM

- `myLib.extendModules` scans directories for `.nix` files and wraps each with an enable option plus `mkIf`.
- Option namespaces: `myNixOS.*`, `myNixDarwin.*`, `myHomeManager.*`.
- Special args available in modules: `pkgs`, `lib`, `config`, `inputs`, `currentSystem`, `currentSystemName`, `currentSystemUser`, `isDarwin`, `myLib`.

## CONVENTIONS

- Nix uses 2 spaces, never tabs, and keeps trailing commas in lists and attrsets.
- Use camelCase for variables/functions/attrs and kebab-case for files/directories.
- Keep `imports` at the top of attrsets and prefer `let ... in` for local bindings.
- Use comment language hints such as `/* bash */` and `/* json */` for multi-line strings.
- Format Nix with `nix fmt` (runs `alejandra`; enforced on staged `.nix` files by `.githooks/pre-commit`).
- Shell scripts use 2 spaces and descriptive comments.

## SUBDIRECTORY AGENTS

| Path                                      | AGENTS.md | Focus                                              |
| ----------------------------------------- | --------- | -------------------------------------------------- |
| `modules/home-manager/features/ai-tools/` | ✅        | Skills, plugins, profiles, MCP                     |
| `modules/home-manager/`                   | ✅        | Cross-platform HM features, bundles, services      |
| `modules/home-manager-linux/`             | ✅        | Linux desktop stack: hyprland, waybar, swaync      |
| `modules/darwin/`                         | ✅        | nix-darwin features, bundles, Homebrew integration |
| `modules/nixos/`                          | ✅        | Bundles, features, services, option namespaces     |
| `modules/home-manager/features/neovim/`   | ✅        | NVF framework, plugin patterns                     |

For AI skill rules, follow `modules/home-manager/features/ai-tools/AGENTS.md`.
