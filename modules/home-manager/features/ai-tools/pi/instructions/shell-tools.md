# Shell Tools

**Context:** `fd`, `rg`, and `ast-grep` are installed globally. For local interactive discovery, use `fd`, `rg`, and `ast-grep` by default. Use POSIX `find`/`grep` only under the exceptions below.

## Relationship to CodeGraph

Use `read` for known files, `rg` for exact text, `fd` for file discovery, and `ast-grep` for syntax patterns.
Use LSP for symbol-precise facts: definitions, references, hover/type info, implementations, and diagnostics.

Use CodeGraph on demand to trace cross-file flow or impact. Check current source when graph results are stale, incomplete, or surprising. If LSP finds no references, check imports, aliases, and source before concluding there are none.

## POSIX fallbacks

For local interactive discovery, use `fd`, `rg`, and `ast-grep` first. If falling back because a modern tool is missing, confirm its absence with `command -v` before using POSIX `find` or `grep`. If the modern tool cannot preserve the required semantics, explain the limitation before using a POSIX alternative.

## Detailed command guidance

When command syntax or semantics are uncertain, consult the matching `fd`, `rg`, or `ast-grep` skill for conversions, ignore/hidden behavior, search options, and advanced patterns.
