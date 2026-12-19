# AI TOOLS MODULE

- Verify toggle isolation without activation: `nix build --no-link .#checks.x86_64-linux.ai-tools`.
- Skills come from the `agent-skills` flake input through `lib.skillsFor`. Add or change skills in the sibling `agent-skills` repository and follow its `AGENTS.md`; for upstream sync, use the `skill-maintainer` workflow.
- [Personal beads configuration](common/beads.nix) owns Linear session credentials and inbound state mapping.
- MCP servers are defined in `common/mcp/default.nix`. Put Pi-only servers and per-field overrides in `programs.pi.mcpServers` in `pi/default.nix`.

## AGY

- Configure agy through upstream `programs.antigravity-cli`.
- Leave `programs.antigravity-cli.settings` unset; agy rewrites `~/.gemini/antigravity-cli/settings.json` on every start. Set `programs.antigravity-cli.managedSettings` instead ([module](../../../../custom-home-manager-options/antigravity-cli/default.nix)): activation merges it into the live file, managed keys win, permission lists are unioned. Never write `~/.gemini/settings.json`; it belongs to the legacy Gemini CLI.
- Verify the merge: `nix build --no-link .#checks.x86_64-linux.antigravity-cli`.
- agy's terminal sandbox mounts only an FHS allowlist plus allowed read paths. On NixOS keep `read_file(/nix/store)` and `read_file(/run/current-system)` in `permissions.allow`, or every sandboxed command fails with `connecting to sandbox server: ... connection reset by peer`.
- Use absolute paths in permission rules. A relative rule such as `read_file(.env)` makes every sandboxed command fail with `non-absolute file path`. The merge only adds rules, so delete a removed rule from the live file by hand.

## LSP

- `common/lsp.nix` is the source of truth for AI-tool LSP servers; tool adapters (`opencode/lsp.nix`, `pi/lsp.nix`) consume `commonLsp`.
- Pi extension loading stays repo-managed by `pi-config/install.sh`, not `programs.pi.extensions` or `settings.json` packages.
- `.pi-lsp.json` in pi-config is preserved legacy state; dreki project overrides use `.pi/lsp.json`.
- Claude Code and Codex do not consume common LSP yet. Treat both as future integrations until projection and generated-config tests exist.

## PI

- [Pi package override](pi/default.nix) applies the [Codex provider-error patch](pi/patches/codex-provider-errors.patch) and runs the [real-adapter regression driver](pi/tests/codex-provider-errors.mjs) before upstream Bun compilation. Keep terminal diagnostics scalar-only and preserve upstream display and retry behavior.
- Run the driver with Bun and a patched `@earendil-works/pi-ai` package directory as its argument; it uses injected fetch responses, without network access or credentials.
- Pi's native Codex proxy provider uses a public dummy token plus command-backed `X-Api-Key`; real Codex tokens stay private to CLIProxyAPI.
- Enable `websockets: true` per proxy Codex credential.
