#!/bin/sh
set -eu
exec agy agentapi send-message "$ANTIGRAVITY_CONVERSATION_ID" "$1"
