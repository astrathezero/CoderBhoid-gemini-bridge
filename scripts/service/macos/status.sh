#!/usr/bin/env bash
# Reports gemini-bridge LaunchAgent status. Exit 0 if running and answering, 3 otherwise.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=_common.sh
source "$SCRIPT_DIR/_common.sh"

print_out="$(launchctl print "$DOMAIN/$LABEL" 2>/dev/null || true)"

loaded="no"
state=""
pid=""
last_exit=""
if [[ -n "$print_out" ]]; then
  loaded="yes"
  state="$(printf '%s\n' "$print_out" | awk '/^[[:space:]]*state =/ { print $NF; exit }')"
  pid="$(printf '%s\n' "$print_out" | awk '/^[[:space:]]*pid = [0-9]+/ { print $3; exit }')"
  last_exit="$(printf '%s\n' "$print_out" | sed -n 's/^[[:space:]]*last exit code = //p' | head -n 1)"
fi
[[ -n "$state" ]] || state="unknown"
[[ -n "$pid" ]] || pid="none"
[[ -n "$last_exit" ]] || last_exit="unknown"

answering="no"
if curl -fsS -m 2 "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1; then
  answering="yes"
fi

plist_status="missing"
if [[ -f "$PLIST" ]]; then
  plist_status="present"
fi
env_status="missing"
if [[ -f "$ENV_FILE" ]]; then
  env_status="present"
fi

echo "Label: $LABEL"
echo "Domain: $DOMAIN"
echo "Plist: $PLIST ($plist_status)"
echo "Env file: $ENV_FILE ($env_status)"
echo "Loaded: $loaded"
echo "State: $state"
echo "PID: $pid"
echo "Last exit code: $last_exit"
echo "/v1/models: $answering (http://127.0.0.1:$PORT/v1/models)"
print_recent_logs 10

if [[ "$loaded" == "yes" && "$state" == "running" && "$pid" != "none" && "$answering" == "yes" ]]; then
  exit 0
fi
exit 3
