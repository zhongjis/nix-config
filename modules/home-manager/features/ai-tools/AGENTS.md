# AI TOOLS MODULE

Profile-based, tool-agnostic configuration for Antigravity CLI (agy), Codex, OpenCode, Claude Code, Pi-family tools, and Factory.ai. Manages skills, plugins, agents, instructions, MCP servers, and permissions.

## GRANULAR TOOL OPTIONS

`myHomeManager.ai-tools.enable` gates shared infrastructure (`common/`, `beads`, shared CLI packages) and is the master switch for every tool under `myHomeManager.ai-tools.<tool>.enable`. Profile defaults use `lib.mkDefault` so any host can override them:
- **`work` defaults:** `pi`, `copilot`
- **`personal` defaults:** `agy`, `claude-code`, `codex`, `pi`
- **Opt-in (default `false` on all profiles):** `factory`, `omp`, `opencode`

Verify toggle isolation without activation: `nix eval --impure --raw --expr '(import ./tests/ai-tools.nix).drvPath'`.

## PROFILE SYSTEM

`myHomeManager.aiProfile` (enum: `"work"` | `"personal"`) → `aiProfileHelpers` exposed via `_module.args`:
- `aiProfileHelpers.profile` — current profile string
- `aiProfileHelpers.isWork` / `aiProfileHelpers.isPersonal` — boolean guards

Set per host in `hosts/{name}/home.nix`. Used for filtering skills, instructions, MCP servers, and plugins.


## COMMANDS

Run from the repo root:

- `nh home switch .`
- `nix flake check`

## BOOTSTRAP AND MAINTENANCE

- Set `myHomeManager.aiProfile` in `hosts/{name}/home.nix` before enabling ai-tools; profile helpers and profile-filtered content depend on it
- `common/default.nix` puts Python 3.12 and Node.js 24 on `PATH` for shared skills, hooks, and MCP runtimes.
- Skills come from the `agent-skills` flake input through `lib.skillsFor`; maintain them in the sibling `agent-skills` repository. `common/instructions/*` files remain locally auto-discovered. Tool-specific instructions, MCP servers, and shared agents stay defined in their respective `default.nix` files
- For upstream/shared skill sync and update policy, follow the `skill-maintainer` workflow instead of inventing ad hoc local conventions here

- [Personal beads configuration](common/beads.nix) owns Linear session credentials and inbound state mapping.

## AGY

- Configure agy through upstream `programs.antigravity-cli`. Rules go to `~/.gemini/GEMINI.md`, skills to `~/.gemini/antigravity-cli/skills/`, and MCP servers to `~/.gemini/config/mcp_config.json`.
- Leave `programs.antigravity-cli.settings` unset; agy rewrites `~/.gemini/antigravity-cli/settings.json` on every start. Set `programs.antigravity-cli.managedSettings` instead ([module](../../../../custom-home-manager-options/antigravity-cli/default.nix)): activation merges it into the live file, managed keys win, permission lists are unioned. Never write `~/.gemini/settings.json`; it belongs to the legacy Gemini CLI.
- Verify the merge: `nix build --no-link -f tests/antigravity-cli.nix`.
- agy's terminal sandbox mounts only an FHS allowlist plus allowed read paths. On NixOS keep `read_file(/nix/store)` and `read_file(/run/current-system)` in `permissions.allow`, or every sandboxed command fails with `connecting to sandbox server: ... connection reset by peer`.
- Use absolute paths in permission rules. A relative rule such as `read_file(.env)` makes every sandboxed command fail with `non-absolute file path`. The merge only adds rules, so delete a removed rule from the live file by hand.
- `programs.antigravity-cli.icm.enable` (ICM module) wires ICM MCP, rules, and skills. Codegraph rules and MCP are set in `agy/default.nix`.
- The herdr-app service links its `herdr-app-session` resume-hook plugin into `~/.gemini/config/plugins/` when agy is enabled; the hook lives with the other panda-focus integrations.

## LSP OWNERSHIP

- `common/lsp.nix` owns the global AI-tool LSP server definitions and exports `commonLsp` via `_module.args`.
- Tool-specific adapters consume `commonLsp` directly: `opencode/lsp.nix` writes OpenCode settings, and `pi/lsp.nix` writes `~/.pi/agent/lsp.json`.
- Pi extension loading remains repo-managed by `pi-config/install.sh`, not `programs.pi.extensions` or `settings.json` packages.
- `pi-config/lsp.json` was removed. `.pi-lsp.json` in pi-config is preserved legacy/non-dreki state; dreki project overrides use `.pi/lsp.json`.
- Claude Code and Codex do not consume common LSP yet. Treat both as future integrations until projection + generated-config tests exist.

## PI RUNTIME PATCH

- [Pi package override](pi/default.nix) applies the [Codex provider-error patch](pi/patches/codex-provider-errors.patch) and runs the [real-adapter regression driver](pi/tests/codex-provider-errors.mjs) before upstream Bun compilation. Keep terminal diagnostics scalar-only and preserve upstream display and retry behavior.
- Run the driver with Bun and a patched `@earendil-works/pi-ai` package directory as its argument; it uses injected fetch responses, without network access or credentials.

## PI NATIVE PROXY CREDENTIALS

- Pi's native Codex proxy provider uses a public dummy token plus command-backed `X-Api-Key`; real Codex tokens stay private to CLIProxyAPI.
- Enable `websockets: true` per proxy Codex credential.

## STRUCTURE

```
ai-tools/
├── default.nix              # Imports common + tool modules, defines aiProfile option
├── profile-option.nix       # aiProfile enum + helpers
├── common/                  # Shared across all tools
│   ├── instructions/        # Markdown instruction files
│   │   ├── general/         # All systems
│   │   ├── work/            # Work profile only
│   │   └── personal/        # Personal profile only
│   ├── mcp/                 # MCP server definitions
│   ├── agents/              # Agent configuration
│   └── lsp.nix              # Global LSP server source of truth exported as commonLsp
├── agy/                     # Antigravity CLI via upstream programs.antigravity-cli
├── codex/                   # Codex CLI config (global config + shared skills)
├── copilot/                 # GitHub Copilot CLI via upstream programs.github-copilot-cli
├── opencode/                # OpenCode-specific
│   ├── plugins/             # oh-my-opencode plugins
│   ├── agents/              # Agent definitions
│   ├── instructions/        # OpenCode-only instructions
│   ├── permission.nix       # Runtime permission wildcards
│   ├── provider.nix         # LLM provider config
│   ├── formatters.nix       # Code formatters
│   └── lsp.nix              # OpenCode adapter from commonLsp to programs.opencode.settings.lsp
├── claude-code/             # Claude Code-specific settings, agents, and instructions
├── pi/                      # Pi-specific settings, instructions, and LSP adapter
└── factory/                 # Factory.ai-specific (skills only, via home.file symlinks)
```

## SKILL SELECTION

The `agent-skills` flake discovers canonical skill directories. Nix selects them at eval time:

```nix
inputs.agent-skills.lib.skillsFor {
  profile = aiProfileHelpers.profile;
  harness = "pi";
}
```

- **Canonical layout**: `skills/common-{general,work,personal}` and `skills/<harness>-{general,work,personal}`
- **Merge order**: common skills → harness-specific skills (harness overrides common on name collision)
- **Consumed via**: each tool module calls `lib.skillsFor` with its harness; Factory creates `home.file` links from that selection

## SKILL CONVENTIONS

- Each skill: directory with `SKILL.md` + optional supporting files
- YAML frontmatter: `name`, `description`, optional `upstream`, optional `adaptedFrom`
- **`upstream` present** → single canonical sync source; can be updated via skill-maintainer. Must be a singular URL string, never a list.
- **`upstream` absent** → locally created; do not attempt upstream sync
- **`adaptedFrom` present** → informational lineage only (e.g., a previous upstream or manually merged source); not used for automated sync or update checks
- Locally authored shared skills must be vendor-neutral — see Genericize rules in skill-maintainer skill
- Default leaf contract is `SKILL.md`; do **not** add a skill-local `AGENTS.md` unless upstream tooling or generated reference packaging clearly requires it
- If a skill leaf keeps `AGENTS.md`, use it for navigation/compatibility only and keep contributor/build workflow in `README.md`

## OPENCODE PLUGIN SYSTEM

Plugins configured via `pluginLib` helpers in `opencode/plugins/`:

- `pluginLib.normalizePluginName` — extracts name from `@scope/plugin@version`, `github:user/repo@ref`, `file:///path`
- `pluginLib.mkOpenCodePluginList` — builds plugin list from generalPlugins + profile-filtered lists
- `pluginLib.hasPlugin` — conditional config based on plugin presence

**oh-my-opencode**: Nix attrsets → JSON generation. Profile overrides via `recursiveUpdate`. Plugins inject settings via `programs.opencode.ohMyOpenCode.settings`.

## MCP SERVERS

Servers are defined in `common/mcp/default.nix`. Pi consumes them via `programs.pi.enableMcpIntegration` (`custom-home-manager-options/pi`, `{env:X}` → `${X}`); Pi-only servers and per-field overrides go in `programs.pi.mcpServers` in `pi/default.nix`, such as `linear-readonly` derived from `linear` when present.

## ADDING NEW SKILLS

1. In the sibling `agent-skills` repository, create the skill under the appropriate common or harness-specific profile directory
2. Add `SKILL.md` with YAML frontmatter (`name`, `description`)
3. If from external source, add `upstream` field (singular canonical URL). If adapting from a prior source alongside a new canonical upstream, add `adaptedFrom` as a YAML list of informational-only lineage URLs.
4. Genericize vendor-specific content for local/shared skills; preserve intentional upstream/generated packaging when that structure is the source artifact
5. Run the agent-skills selector, Skills CLI, and flake checks; push the catalog commit
6. Update the `agent-skills` input here, run `nix flake check`, then apply with `nh home switch .`
For contributor-oriented build, validation, or generation steps inside a skill directory, document them in that skill's `README.md`, not here.
