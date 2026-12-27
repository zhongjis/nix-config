// Runs a small POSIX shell script in one launch: each launch from a mod forks the whole app, so several Git calls go
// together. One source here, linked into each mod that uses it; Nix copies it into each mod folder (Herdr refuses
// imports from outside a mod's folder).
//
// Where no `sh` can be started (Windows with only Git on PATH), Git runs the script with the shell it brings, as an
// alias. Git starts an alias in the repo's top folder and may point it at that repo: both are undone first.
import { exec } from "herdr";

export const script = (text, args = [], options = {}) => exec("sh", ["-c", text, "sh", ...args], options)
  .catch(() => exec("git", ["-c", `alias.herdr-script=!f() { cd "./$GIT_PREFIX"; unset GIT_DIR GIT_WORK_TREE GIT_PREFIX\n${text}\n}; f`, "herdr-script", ...args], options));
