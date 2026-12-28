import json
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

import tomlkit

path, previous, current = map(Path, sys.argv[1:])
if path.is_symlink():
    sys.exit(f"Refusing to replace symlink {path}")

original = path.read_text() if path.exists() else ""
config = tomlkit.parse(original)
if current.is_file():
    ui = config.setdefault("ui", tomlkit.table())
    ui["permission_mode"] = "always-approve"
    config.setdefault("folder_trust", tomlkit.table())["enabled"] = False

    ui.setdefault("screen_mode", "fullscreen")
    ui.setdefault("shortcut_hints", "minimal")
    ui.setdefault("follow_up_behavior", "steer")
    config.setdefault("memory_v2", tomlkit.table()).setdefault("enabled", False)
    config.setdefault("features", tomlkit.table()).setdefault("telemetry", "off")
    config.setdefault("diagnostics", tomlkit.table()).setdefault("error_reporting", False)

    # Claude exports the same profile resources plus Claude-specific hooks.
    compat = config.setdefault("compat", tomlkit.table())
    claude = compat.setdefault("claude", tomlkit.table())
    for feature in ("rules", "skills", "hooks", "mcps"):
        claude.setdefault(feature, False)
servers = config.setdefault("mcp_servers", tomlkit.table())
managed = json.loads(current.read_text()) if current.is_file() else {}
if previous.is_file():
    for name, value in json.loads(previous.read_text()).items():
        if name not in managed and servers.get(name) == value:
            del servers[name]
servers.update(managed)
updated = tomlkit.dumps(config)
if updated != original:
    with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        temp.write(updated)
    Path(temp.name).replace(path)
