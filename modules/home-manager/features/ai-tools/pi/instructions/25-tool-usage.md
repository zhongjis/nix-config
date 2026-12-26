# Tool usage

For local code exploration, read known files directly. Use `fd` to find files, `rg` for text searches, and `ast-grep` for syntax patterns and structural refactoring.

Use Pi’s LSP tools for definitions, references, implementations, types, and diagnostics. If they find no references, check imports, aliases, and source before concluding there are none.

In projects with a `.codegraph/` marker, use Pi’s native CodeGraph tools on demand for complex cross-file questions. Use `codegraph_explore` for related symbols, `codegraph_node` for one symbol, `codegraph_callers` for incoming calls, and `codegraph_impact` to trace affected code. Ordinary searches need no CodeGraph query. Check the current source when results look stale, incomplete, or surprising.

## POSIX fallbacks

Before falling back to `find` or `grep` because a preferred tool is missing, confirm its absence with `command -v`. If the preferred tool cannot preserve the required semantics, explain the limitation before using a POSIX alternative.

## Detailed command guidance

When command syntax or semantics are uncertain, consult the matching `fd`, `rg`, or `ast-grep` skill when available. These cover conversions, ignore rules, hidden files, and advanced search options.
