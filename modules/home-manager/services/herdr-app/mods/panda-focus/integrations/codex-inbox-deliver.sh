#!/bin/sh
set -eu
exec codex queue --thread "$CODEX_THREAD_ID" --message "$1"
