# NEOVIM MODULE

- Editor-wide behavior (options, keymaps, autocmds, user commands, shared Lua) lives in `nvf/config/`; one plugin per file in `nvf/plugins/`.
- Prefer `vim.*` options; use `_type = "lua-inline"` only when NVF cannot express the behavior.
- Put multi-step Lua in `nvf/config/lua/*.lua` loaded via `vim.extraLuaFiles`, not in large inline strings.
- Formatter fixes can span `nvf/plugins/lsp/formatter.nix` and per-language overrides in `nvf/plugins/lsp/default.nix`; check both.
- Add an external CLI dependency in the module that needs it.
