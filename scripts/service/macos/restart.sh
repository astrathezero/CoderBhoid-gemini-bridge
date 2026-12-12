#!/usr/bin/env bash
# Restarts the gemini-bridge LaunchAgent and waits for it to become healthy.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=_common.sh
source "$SCRIPT_DIR/_common.sh"

if ! launchctl kickstart -k "$DOMAIN/$LABEL"; then
  echo "error: could not kickstart $DOMAIN/$LABEL (is the service installed? run install first)" >&2
  exit 1
fi

if wait_for_bridge_health; then
  pid_now="$(service_pid || true)"
  echo "OK gemini-bridge service restarted (label=$LABEL pid=${pid_now:-unknown} port=$PORT url=http://127.0.0.1:$PORT/v1/models)"
else
  echo "error: gemini-bridge did not answer http://127.0.0.1:$PORT/v1/models within 20s" >&2
  print_recent_logs 30
  exit 1
fi
