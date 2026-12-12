#!/usr/bin/env bash
# Follows both gemini-bridge log files (stdout and stderr).

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=_common.sh
source "$SCRIPT_DIR/_common.sh"

mkdir -p "$LOG_DIR"
touch "$LOG_DIR/bridge.log" "$LOG_DIR/bridge.err.log"
tail -n 100 -F "$LOG_DIR/bridge.log" "$LOG_DIR/bridge.err.log"
