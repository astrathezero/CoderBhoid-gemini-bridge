#!/usr/bin/env bash
# Shared setup for the gemini-bridge macOS service scripts. Sourced, not run.
# shellcheck shell=bash

set -euo pipefail

_GB_SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# scripts/service/macos/ -> repo root is three directories up from this file's dir.
REPO="$(cd -- "$_GB_SCRIPT_DIR/../../.." && pwd -P)"
LABEL="${GEMINI_BRIDGE_LABEL:-com.gemini-bridge}"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="$HOME/Library/Logs/gemini-bridge"
DOMAIN="gui/$(id -u)"
ENV_FILE="${GEMINI_BRIDGE_ENV_FILE:-$HOME/.config/gemini-bridge/service.env}"
LAUNCHER="$REPO/scripts/service/launch.js"
PORT=8765

if [[ -f "$ENV_FILE" ]]; then
  _port_line="$(grep -E '^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=' "$ENV_FILE" | tail -n 1 || true)"
  if [[ -n "$_port_line" ]]; then
    _port_value="${_port_line#*=}"
    _port_value="${_port_value#"${_port_value%%[![:space:]]*}"}"
    _port_value="${_port_value%"${_port_value##*[![:space:]]}"}"
    case "$_port_value" in
      \"*\")
        _port_value="${_port_value#\"}"
        _port_value="${_port_value%\"}"
        ;;
      \'*\')
        _port_value="${_port_value#\'}"
        _port_value="${_port_value%\'}"
        ;;
    esac
    if [[ "$_port_value" =~ ^[0-9]+$ ]]; then
      PORT="$_port_value"
    fi
  fi
  unset _port_line _port_value
fi

# Prints the pid of the loaded service, or nothing when not loaded/running.
service_pid() {
  local out
  out="$(launchctl print "$DOMAIN/$LABEL" 2>/dev/null || true)"
  if [[ -z "$out" ]]; then
    return 0
  fi
  printf '%s\n' "$out" | awk '/^[[:space:]]*pid = [0-9]+/ { print $3; exit }'
}

# Waits up to 20s for http://127.0.0.1:$PORT/v1/models to answer.
wait_for_bridge_health() {
  local deadline
  deadline=$(( $(date +%s) + 20 ))
  while [[ "$(date +%s)" -lt "$deadline" ]]; do
    if curl -fsS -m 2 "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  curl -fsS -m 2 "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1
}

# Prints the last N lines of both log files (default 30).
print_recent_logs() {
  local lines="${1:-30}"
  local f
  for f in "$LOG_DIR/bridge.log" "$LOG_DIR/bridge.err.log"; do
    echo "--- $f (last $lines lines) ---"
    if [[ -f "$f" ]]; then
      tail -n "$lines" "$f" || true
    else
      echo "(log file missing)"
    fi
  done
}
