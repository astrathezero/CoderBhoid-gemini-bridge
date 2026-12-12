#!/usr/bin/env bash
# Removes the gemini-bridge LaunchAgent. Logs and the env file are kept.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=_common.sh
source "$SCRIPT_DIR/_common.sh"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
rm -f "$PLIST"

echo "removed service plist: $PLIST"
echo "kept logs in: $LOG_DIR (bridge.log, bridge.err.log)"
echo "kept env file at: $ENV_FILE"
