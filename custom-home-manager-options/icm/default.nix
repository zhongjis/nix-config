{
  config,
  lib,
  options,
  pkgs,
  inputs ? {},
  ...
}: let
  inherit (pkgs.stdenv.hostPlatform) system isDarwin isLinux;
  cfg = config.programs.icm;
  tomlFormat = pkgs.formats.toml {};
  configuredDatabase = cfg.settings.store.path or "";
  defaultDatabase =
    if isDarwin
    then "${config.home.homeDirectory}/Library/Application Support/dev.icm.icm/memories.db"
    else "${config.xdg.dataHome}/icm/memories.db";
  daemonDatabase =
    if configuredDatabase == ""
    then defaultDatabase
    else if lib.hasPrefix "/" configuredDatabase
    then configuredDatabase
    else "${config.home.homeDirectory}/${configuredDatabase}";
  daemonBaseUrl = "http://${cfg.daemon.address}";
  daemonUrl = "${daemonBaseUrl}/mcp";

  defaultIcmPackage =
    if inputs ? llm-agents
    then inputs.llm-agents.packages.${system}.icm
    else null;

  claudeEnabled = config.programs.claude-code.icm.enable;
  codexEnabled = config.programs.codex.icm.enable;
  piEnabled = config.programs.pi.icm.enable;
  agyEnabled = config.programs.antigravity-cli.icm.enable;
  opencodeEnabled = config.programs.opencode.icm.enable;
  anyIntegrationEnabled = claudeEnabled || codexEnabled || piEnabled || agyEnabled || opencodeEnabled || config.programs.grok.icm.enable;
  anyEnabled = anyIntegrationEnabled || cfg.daemon.enable;

  # Stable profile path, not a /nix/store path, so hooks and MCP configs survive package bumps.
  # Also the prefix that identifies icm-owned hook entries for updates and removal.
  icmBin = "${config.home.profileDirectory}/bin/icm";
  hookPrefix = "${icmBin} ";

  hookEntry = args: matcher:
    {
      hooks = [
        {
          type = "command";
          command = "${icmBin} ${args}";
        }
      ];
    }
    // lib.optionalAttrs (matcher != null) {inherit matcher;};

  # Read hooks use --no-embeddings so SessionStart/UserPromptSubmit never pay a cold ONNX load.
  # PostToolUse is intentionally omitted: raw tool scraping floods the store and leaves
  # unprocessed pending_extractions; agents write curated facts and memoirs via ICM MCP instead.
  claudeHooks = {
    SessionStart = [(hookEntry "--no-embeddings hook start" null)];
    PreToolUse = [(hookEntry "hook pre" "Bash")];
    UserPromptSubmit = [(hookEntry "--no-embeddings hook prompt" null)];
    PreCompact = [(hookEntry "hook compact" null)];
    SessionEnd = [(hookEntry "hook end" null)];
  };

  # No PostToolUse: Codex fires it on every shell command and floods the store (icm #288).
  codexHooks = {
    SessionStart = [(hookEntry "--no-embeddings hook start" null)];
    PreToolUse = [(hookEntry "hook pre" "Bash")];
    UserPromptSubmit = [(hookEntry "--no-embeddings hook prompt" null)];
  };

  # Strips every icm-owned entry (matched by profile binary prefix + " hook "), then re-adds
  # the wanted ones when enabled. Other hooks and keys are left untouched.
  mergeHooksFilter = pkgs.writeText "icm-merge-hooks.jq" ''
    def isIcm: any((.hooks // [])[]; ((.command // "") | type) == "string" and ((.command // "") | startswith($prefix)) and ((.command // "") | contains(" hook ")));
    (has("hooks")) as $hadHooks
    | .hooks = ((.hooks // {}) | with_entries(
        if (.value | type) == "array" and (.value | any(isIcm))
        then (.value |= map(select(isIcm | not))) | select(.value != [])
        else .
        end))
    | if $enable
      then reduce ($entries | to_entries[]) as $e (.; .hooks[$e.key] = ((.hooks[$e.key] // []) + $e.value))
      else .
      end
    | if (.hooks == {}) and ($hadHooks | not) then del(.hooks) else . end
  '';

  mergeHooksScript = file: enable: entries: ''
    icm_file=${lib.escapeShellArg file}
    if [ -f "$icm_file" ] || ${lib.boolToString enable}; then
      if [ ! -e "$icm_file" ]; then
        $DRY_RUN_CMD mkdir -p "$(dirname "$icm_file")"
        $DRY_RUN_CMD sh -c 'printf "{}\n" > "$1"' sh "$icm_file"
      fi
      if [ -f "$icm_file" ]; then
        icm_tmp="$(mktemp)"
        ${lib.getExe pkgs.jq} \
          --arg prefix ${lib.escapeShellArg hookPrefix} \
          --argjson enable ${lib.boolToString enable} \
          --argjson entries ${lib.escapeShellArg (builtins.toJSON entries)} \
          -f ${mergeHooksFilter} "$icm_file" > "$icm_tmp"
        # Write only on a semantic change so repeated switches leave the file byte-identical.
        if ! ${lib.getExe pkgs.jq} -e -n --slurpfile a "$icm_file" --slurpfile b "$icm_tmp" '$a == $b' > /dev/null; then
          $DRY_RUN_CMD sh -c 'cat "$1" > "$2"' sh "$icm_tmp" "$icm_file"
        fi
        rm -f "$icm_tmp"
      fi
    fi
  '';

  claudeMcpServer =
    if cfg.daemon.enable
    then {
      type = "http";
      url = daemonUrl;
    }
    else {
      type = "stdio";
      command = icmBin;
      args = ["serve" "--compact"];
    };

  mergeClaudeMcpFilter = pkgs.writeText "icm-merge-claude-mcp.jq" ''
    (has("mcpServers")) as $hadMcp
    | if $enable
      then .mcpServers = ((.mcpServers // {}) + {icm: $server})
      else
        if (.mcpServers | type) == "object" then del(.mcpServers.icm) else . end
        | if (.mcpServers == {}) and ($hadMcp | not) then del(.mcpServers) else . end
      end
  '';

  mergeClaudeMcpScript = file: enable: server: ''
    icm_file=${lib.escapeShellArg file}
    if [ -f "$icm_file" ] || ${lib.boolToString enable}; then
      if [ ! -e "$icm_file" ]; then
        $DRY_RUN_CMD mkdir -p "$(dirname "$icm_file")"
        $DRY_RUN_CMD sh -c 'printf "{}\n" > "$1"' sh "$icm_file"
      fi
      if [ -f "$icm_file" ]; then
        icm_tmp="$(mktemp)"
        ${lib.getExe pkgs.jq} \
          --argjson enable ${lib.boolToString enable} \
          --argjson server ${lib.escapeShellArg (builtins.toJSON server)} \
          -f ${mergeClaudeMcpFilter} "$icm_file" > "$icm_tmp"
        if ! ${lib.getExe pkgs.jq} -e -n --slurpfile a "$icm_file" --slurpfile b "$icm_tmp" '$a == $b' > /dev/null; then
          $DRY_RUN_CMD sh -c 'cat "$1" > "$2"' sh "$icm_tmp" "$icm_file"
        fi
        rm -f "$icm_tmp"
      fi
    fi
  '';

  # Shell convenience wrapper that routes CLI calls through the warm HTTP daemon.
  icmMcp = pkgs.writeShellApplication {
    name = "icm-mcp";
    runtimeInputs = [cfg.package pkgs.curl pkgs.jq];
    text = builtins.readFile ./icm-mcp.sh;
  };
  icmCmd =
    if cfg.daemon.enable
    then "icm-mcp"
    else "icm";

  icmContext = ''
    ## Persistent memory (ICM)

    [ICM](https://github.com/rtk-ai/icm) is the shared persistent memory backbone across Claude Code, Codex, Pi, and Antigravity. Use it actively.

    Prefer the **`icm` MCP tools** (connected to the shared warm daemon) over shell commands. If MCP tools are unavailable in the current session, fall back to `${icmCmd}` (or `icm --no-embeddings` for `list` / `wake-up`).

    ### Recall (before starting work)
    - Episodic memories: `icm_memory_recall` (filter by `topic` when narrowing; search only what is relevant).
    - Permanent project knowledge: `icm_memoir_list` / `icm_memoir_show` / `icm_memoir_search`.
    - Past mistakes: `icm_feedback_search`.

    ### Store triggers
    Use `icm_memory_store` (one crisp, standalone fact per call) when:
    1. **Error resolved**: topic `errors-resolved`, importance `high`, 3-5 keywords.
    2. **Architecture/design decision**: topic `decisions-{project}`, importance `high`.
    3. **User preference or correction**: topic `preferences`, importance `critical` (and `icm_feedback_record` when correcting a mistaken assumption).
    4. **Significant task completed**: topic `context-{project}`, importance `high`.
    5. **Long session (~20+ tool calls without a store)**: store a concise progress summary.

    ### Permanent knowledge (Memoirs)
    Use `icm_memoir_create` / `icm_memoir_add_concept` / `icm_memoir_refine` (instead of `icm_memory_store`) for foundational project architecture, stable module boundaries, and core conventions that should never decay.

    ### Hygiene
    - Do NOT store raw command output, grep dumps, ephemeral state (build logs, git status), trivia already in repo docs, or secrets.
    - Prefer `icm_memory_update` / `icm_memory_forget` / `icm_memory_consolidate` to keep topics lean rather than appending duplicates.
  '';

  icmSkills = {
    icm-recall = pkgs.writeTextDir "SKILL.md" ''
      ---
      name: icm-recall
      description: Search ICM persistent memory. Use when the user asks to recall, look up, or check what is remembered about a topic, or before starting work that may depend on earlier sessions.
      ---

      # icm-recall

      Search ICM memory for the user's query using the `icm_memory_recall` MCP tool (and `icm_memoir_search` for permanent architecture concepts).

      If MCP tools are unavailable, fall back to:

      ```bash
      ${icmCmd} recall "<query>" --limit 10
      ```

      With no query, load the wake-up pack instead:

      ```bash
      icm --no-embeddings wake-up --max-tokens 800
      ```
    '';
    icm-remember = pkgs.writeTextDir "SKILL.md" ''
      ---
      name: icm-remember
      description: Store a fact in ICM persistent memory. Use when the user says remember this, save this to memory, or asks to store a decision, preference, or lesson.
      ---

      # icm-remember

      Store the user's fact via `icm_memory_store` using the standard topic conventions:
      - User preference: `preferences` (importance `critical`)
      - Architecture/design decision: `decisions-<project>` (importance `high`)
      - Resolved error: `errors-resolved` (importance `high`)
      - Project context: `context-<project>` (importance `high`)

      For permanent, non-decaying project architecture concepts, use `icm_memoir_add_concept` or `icm_memoir_refine` instead.

      If MCP tools are unavailable, fall back to:

      ```bash
      ${icmCmd} store -t "context-<project>" -c "<text>" -i high
      ```
    '';
  };

  # Lazy: only evaluated when OpenCode integration is enabled.
  icmSrc = cfg.package.src;
in {
  options.programs.icm = {
    package = lib.mkOption {
      type = lib.types.nullOr lib.types.package;
      default = defaultIcmPackage;
      defaultText = lib.literalExpression "inputs.llm-agents.packages.\${pkgs.stdenv.hostPlatform.system}.icm";
      description = "icm package shared by every agent integration and the daemon.";
    };

    daemon = {
      enable = lib.mkEnableOption "the shared ICM HTTP/MCP user service (systemd on Linux, launchd on macOS)";
      address = lib.mkOption {
        type = lib.types.strMatching "(127[.]0[.]0[.]1|[[]::1[]]):[0-9]+";
        default = "127.0.0.1:9876";
        description = "Loopback listen address for the ICM HTTP/MCP daemon.";
      };
    };

    settings = lib.mkOption {
      type = tomlFormat.type;
      default = {};
      description = "icm config.toml contents, written where icm reads its user config.";
    };
  };

  options.programs.claude-code.icm.enable = lib.mkEnableOption "icm MCP, rules, skills, and read hooks for Claude Code";
  options.programs.codex.icm.enable = lib.mkEnableOption "icm MCP, rules, skills, and read hooks for Codex";
  options.programs.pi.icm.enable = lib.mkEnableOption "icm MCP, context, and skills for Pi";
  options.programs.antigravity-cli.icm.enable = lib.mkEnableOption "icm MCP, context, and skills for Antigravity CLI";
  options.programs.opencode.icm.enable = lib.mkEnableOption "icm plugin for OpenCode";
  options.programs.grok.icm.enable = lib.mkEnableOption "ICM MCP, context, and skills for Grok Build";

  config = lib.mkMerge [
    {
      _module.args.grokIcm = {
        context = icmContext;
        skills = icmSkills;
        server = removeAttrs claudeMcpServer ["type"];
      };
    }
    {
      # Runs even when disabled so turning a toggle off removes icm's entries.
      home.activation.icmClaudeHooks = lib.hm.dag.entryAfter ["linkGeneration"] (
        mergeHooksScript "${config.home.homeDirectory}/.claude/settings.json" claudeEnabled claudeHooks
      );
      home.activation.icmClaudeMcp = lib.hm.dag.entryAfter ["linkGeneration"] (
        mergeClaudeMcpScript "${config.home.homeDirectory}/.claude.json" claudeEnabled claudeMcpServer
      );
      home.activation.icmCodexHooks = lib.hm.dag.entryAfter ["linkGeneration"] (
        mergeHooksScript "${config.home.homeDirectory}/.codex/hooks.json" codexEnabled codexHooks
      );
    }
    (lib.mkIf anyEnabled {
      assertions = [
        {
          assertion = cfg.package != null;
          message = ''
            programs.icm.package must be set when an icm integration or daemon is enabled.
            If you import this module outside this flake, pass the package explicitly or provide inputs.llm-agents.
          '';
        }
      ];

      home.packages = [cfg.package];

      home.file."icm/config.toml" = {
        target =
          if isDarwin
          then "Library/Application Support/dev.icm.icm/config.toml"
          else "${config.xdg.configHome}/icm/config.toml";
        source = tomlFormat.generate "icm-config.toml" cfg.settings;
      };

      # icm decays weights on recall but never prunes on its own. Unused medium
      # memories fall below 0.3 after ~23 days; high and critical are never pruned.
      systemd.user.services.icm-prune = lib.mkIf isLinux {
        Unit.Description = "Prune decayed icm memories";
        Service = {
          Type = "oneshot";
          ExecStart = "${lib.getExe cfg.package} --db ${lib.escapeShellArg daemonDatabase} --no-embeddings prune --threshold 0.3";
        };
      };
      systemd.user.timers.icm-prune = lib.mkIf isLinux {
        Timer = {
          OnCalendar = "daily";
          Persistent = true;
          RandomizedDelaySec = "1h";
        };
        Install.WantedBy = ["timers.target"];
      };
      launchd.agents.icm-prune = lib.mkIf isDarwin {
        enable = true;
        config = {
          Label = "org.nix-community.home.icm-prune";
          ProgramArguments = [
            (lib.getExe cfg.package)
            "--db"
            daemonDatabase
            "--no-embeddings"
            "prune"
            "--threshold"
            "0.3"
          ];
          StartCalendarInterval = [
            {
              Hour = 3;
              Minute = 15;
            }
          ];
        };
      };
    })
    (lib.mkIf anyIntegrationEnabled {
      # Keep automatic preventive backups bounded so SQLite snapshots don't pile up on disk.
      programs.icm.settings.store.backup.keep_backups = lib.mkDefault 2;
      # summarizer `auto`: hook-driven extraction (PreCompact/SessionEnd) uses the
      # invoking agent's CLI; no raw tool-output dumps. [store].path stays unset so
      # per-repo .icm/ databases keep working.
      programs.icm.settings.extraction = {
        store_raw = false;
        summarizer.provider = "auto";
      };
      # ~4x less CPU than the multilingual-e5-large default, Chinese kept. A
      # database keeps its recorded model until `icm embed --migrate` runs; see
      # the icm-migrate skill.
      programs.icm.settings.embeddings.model = lib.mkDefault "intfloat/multilingual-e5-base";
    })
    (lib.mkIf cfg.daemon.enable {
      xdg.configFile."icm/daemon.json".text = builtins.toJSON {
        url = daemonUrl;
        database = daemonDatabase;
      };
      systemd.user.services.icm = lib.mkIf isLinux {
        Unit = {
          Description = "ICM HTTP/MCP daemon";
          After = ["network.target"];
        };
        Service = {
          ExecStart = "${lib.getExe cfg.package} --db ${lib.escapeShellArg daemonDatabase} serve --compact --http ${lib.escapeShellArg cfg.daemon.address}";
          WorkingDirectory = config.home.homeDirectory;
          Restart = "on-failure";
          RestartSec = "5s";
        };
        Install.WantedBy = ["default.target"];
      };
      launchd.agents.icm = lib.mkIf isDarwin {
        enable = true;
        config = {
          Label = "org.nix-community.home.icm";
          ProgramArguments = [
            (lib.getExe cfg.package)
            "--db"
            daemonDatabase
            "serve"
            "--compact"
            "--http"
            cfg.daemon.address
          ];
          WorkingDirectory = config.home.homeDirectory;
          RunAtLoad = true;
          KeepAlive = true;
        };
      };
      home.packages = [icmMcp];
    })
    (lib.mkIf claudeEnabled {
      programs.claude-code.rules.icm = icmContext;
      programs.claude-code.skills = icmSkills;
    })
    (lib.mkIf codexEnabled {
      programs.codex =
        {
          context = lib.mkAfter icmContext;
          skills = icmSkills;
        }
        // lib.optionalAttrs (options.programs.codex ? seedSettings) {
          seedSettings.mcp_servers.icm =
            if cfg.daemon.enable
            then {
              enabled = true;
              url = daemonUrl;
            }
            else {
              enabled = true;
              command = icmBin;
              args = ["serve" "--compact"];
            };
        };
    })
    (lib.mkIf piEnabled {
      programs.pi.context = lib.mkAfter icmContext;
      programs.pi.skills = icmSkills;
      programs.pi.mcpServers.icm =
        if cfg.daemon.enable
        then {
          command = icmBin;
          args = ["serve" "--compact" "--http-proxy" daemonBaseUrl];
        }
        else {
          command = icmBin;
          args = ["serve" "--compact"];
        };
    })
    (lib.mkIf agyEnabled {
      programs.antigravity-cli.context.GEMINI = lib.mkAfter icmContext;
      programs.antigravity-cli.skills = icmSkills;
      programs.antigravity-cli.mcpServers.icm =
        if cfg.daemon.enable
        then {url = daemonUrl;}
        else {
          command = icmBin;
          args = ["serve" "--compact"];
        };
    })
    (lib.mkIf opencodeEnabled {
      xdg.configFile."opencode/plugins/icm.ts".source = icmSrc + "/plugins/opencode-icm.ts";
    })
  ];
}
