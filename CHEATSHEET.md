# Cheatsheet

## CLIProxyAPI and CPA Usage Keeper

Copy a CLIProxyAPI client API key (one per agent: `claude`, `pi`, `agy`, `codex`):

```bash
wl-copy < ~/.local/state/cliproxyapi/api-keys/claude
```

Copy the CPA Usage Keeper admin password:

```bash
wl-copy < ~/.local/state/cpa-usage-keeper/login-password
```

These commands copy secrets to the clipboard without printing them in the terminal. Clear the clipboard after use.
