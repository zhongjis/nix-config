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
| Add NixOS system feature          | `modules/nixos/features/`                                                        | Gets `myNixOS.{name}.enable`                                                                            |
| Add cross-platform HM feature     | `modules/home-manager/features/`                                                 | Platform-specific HM config goes in `modules/home-manager-linux/` or `modules/home-manager-darwin/`     |
| Add Linux desktop HM feature      | `modules/home-manager-linux/features/` or `modules/home-manager-linux/services/` |                                                                                                         |
| Add Darwin system feature         | `modules/darwin/features/`                                                       | CLI tools come from Nix; Homebrew is only for macOS apps and taps, and stays in `modules/darwin/`       |
| Add AI skill                      | Sibling `agent-skills/skills/` catalog                                           | See `modules/home-manager/features/ai-tools/AGENTS.md`                                                  |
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
- Verify changes with the smallest relevant check. Run `nix flake check` only when broader flake validation is warranted.

## MODULE SYSTEM

- `myLib.extendModules` scans `features/`, `bundles/`, and `services/` for `.nix` files and wraps each with an enable option plus `mkIf`. Add the file and enable the generated option; do not hand-register it.
- Option namespaces: `myNixOS.*`, `myNixDarwin.*`, `myHomeManager.*`.
- Bundles compose features with `lib.mkDefault`; keep features independent and put final overrides in host config.
- Special args available in modules: `pkgs`, `lib`, `config`, `inputs`, `currentSystem`, `currentSystemName`, `currentSystemUser`, `isDarwin`, `myLib`.

## GOTCHAS

- `system.stateVersion` and `home.stateVersion` are host-owned migration boundaries; check the host before changing them.
- Home Manager-owned changes (including Pi settings under `programs.pi`) require `nh home switch .`, not `nh os switch .` or `nh darwin switch .`.
- Edit secrets with `nix run nixpkgs#sops -- secrets.yaml`; the age key lives at `~/.config/sops/age/keys.txt`.
- Use camelCase for Nix variables, functions, and attrs.
- Use comment language hints such as `/* bash */` and `/* json */` for multi-line strings.
- Keep `imports` at the top of attrsets and prefer `let ... in` for local bindings.
- Shell scripts use 2 spaces and descriptive comments.

## ICM AND BEADS

- [The ICM custom module](custom-home-manager-options/icm/default.nix) owns shared agent MCP, rules, skills, read hooks, pruning, and the loopback HTTP/MCP daemon. Verify it without activation: `nix build --no-link .#checks.x86_64-linux.icm`.
- Migrating a host's icm database to the `intfloat/multilingual-e5-base` embedding model: follow the user-invoked [`icm-migrate` skill](.agents/skills/icm-migrate/SKILL.md).
- Beads: [module](custom-home-manager-options/beads), [eval check](tests/beads.nix), and [operations guide](docs/guides/beads.md) own the global shared database and login service.
