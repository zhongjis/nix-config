# AI Tools Instructions

Global agent instructions are generated from markdown sources here. Each harness writes them into its own global file (AGENTS.md, CLAUDE.md rules, or a context file).

## Sources

| Path | Reaches |
| --- | --- |
| `common/instructions/general/*.md` | every harness, every profile |
| `common/instructions/work/*.md` | every harness, `aiProfile = "work"` |
| `common/instructions/personal/*.md` | every harness, `aiProfile = "personal"` |
| `pi/instructions/*.md` | Pi replaces each selected common instruction with the same filename in place. Unmatched Pi files are ignored. |
| `opencode/instructions/*.md` | OpenCode only |
| `claude-code/rules/*.md` | Claude Code only |

`common/instructions/default.nix` auto-discovers `.md` files and exposes them as `commonInstructions`. Do not register files by hand.

## Rules for new instructions

- Prefix with `NN-` to set concat order. Ranges: 00-09 core, 10-29 environment/tooling, 30-69 domain, 70-89 nice-to-have, 90-99 formatting/meta.
- Prefix with `disabled-` to skip a file.
- Sources are concatenated into one file. Never reference another source by filename.
- Put a rule in `common/` unless it depends on one harness's tools.
- Task-specific procedures belong in skills (sibling `agent-skills` repo), not here.
