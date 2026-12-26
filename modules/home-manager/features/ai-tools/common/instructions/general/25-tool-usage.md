# Tool usage

For local code exploration, read known files directly. Use `fd` to find files, `rg` for text searches, and `ast-grep` for syntax patterns and structural refactoring.

When LSP is available, use it for definitions, references, implementations, types, and diagnostics. If it finds no references, check imports, aliases, and source before concluding there are none.

In projects with a `.codegraph/` marker, use CodeGraph on demand for complex cross-file questions. Ordinary searches need no CodeGraph query. Check the current source when results look stale, incomplete, or surprising.

Use CodeGraph MCP tools when available. Otherwise, run the CLI from the project root.

- `codegraph explore "<query>"` finds related symbols and source.
- `codegraph node "<symbol>"` shows one symbol’s definition and relationships.
- `codegraph callers "<symbol>"` lists incoming calls.
- `codegraph impact "<symbol>"` traces affected code.
- `codegraph --help` lists other commands.

## POSIX fallbacks

Before falling back to `find` or `grep` because a preferred tool is missing, confirm its absence with `command -v`. If the preferred tool cannot preserve the required semantics, explain the limitation before using a POSIX alternative.

## Detailed command guidance

When command syntax or semantics are uncertain, consult the matching `fd`, `rg`, or `ast-grep` skill when available. These cover conversions, ignore rules, hidden files, and advanced search options.
