#!/usr/bin/env bash
# Installs the gemini-bridge per-user LaunchAgent (label com.gemini-bridge).

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=_common.sh
source "$SCRIPT_DIR/_common.sh"

FORCE=0
for arg in "$@"; do
  case "$arg" in
    --force)
      FORCE=1
      ;;
    *)
      echo "error: unknown argument: $arg" >&2
      echo "Usage: $0 [--force]" >&2
      exit 2
      ;;
  esac
done

NODE="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE" || ! -x "$NODE" ]]; then
  echo "error: node executable not found (looked for NODE_BIN='${NODE_BIN:-}' and 'node' on PATH)" >&2
  echo "error: set NODE_BIN to a node binary and re-run" >&2
  exit 1
fi

# Refuse to steal the port from some other process (never kill it).
service_pid_now="$(service_pid || true)"
listening_pids="$(lsof -nP "-iTCP:$PORT" -sTCP:LISTEN -t 2>/dev/null || true)"
if [[ "$FORCE" -eq 1 && -n "$listening_pids" ]]; then
  echo "warning: --force given, skipping the port-$PORT listener check" >&2
elif [[ "$FORCE" -eq 0 && -n "$listening_pids" ]]; then
  while IFS= read -r _pid; do
    [[ -z "$_pid" ]] && continue
    if [[ "$_pid" != "$service_pid_now" ]]; then
      _cmd="$(ps -p "$_pid" -o command= 2>/dev/null || true)"
      echo "error: port $PORT is already listening (pid=$_pid command=${_cmd:-unknown})" >&2
      echo "error: stop it first, or re-run install with --force" >&2
      exit 1
    fi
  done <<< "$listening_pids"
fi

mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents" "$(dirname -- "$ENV_FILE")"
touch "$LOG_DIR/bridge.log" "$LOG_DIR/bridge.err.log"
if [[ ! -e "$ENV_FILE" ]]; then
  cp "$REPO/scripts/service/service.env.example" "$ENV_FILE"
  echo "created example env file at $ENV_FILE"
fi

LAUNCHER="$REPO/scripts/service/launch.js"
TEMPLATE="$SCRIPT_DIR/com.gemini-bridge.plist.template"

# PATH for the agent: node's dir, then the current PATH, then standard dirs (deduped, order kept).
NODE_DIR="$(dirname -- "$NODE")"
RAW_PATH="$NODE_DIR:$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
DEDUPED_PATH=""
IFS=':' read -r -a _path_entries <<< "$RAW_PATH" || true
for _entry in "${_path_entries[@]}"; do
  [[ -z "$_entry" ]] && continue
  # Drop the node_modules/.bin and node-gyp entries `npm run` adds to PATH.
  case "$_entry" in
    */node_modules/.bin | */node-gyp-bin) continue ;;
  esac
  case ":$DEDUPED_PATH:" in
    *":$_entry:"*) continue ;;
  esac
  if [[ -z "$DEDUPED_PATH" ]]; then
    DEDUPED_PATH="$_entry"
  else
    DEDUPED_PATH="$DEDUPED_PATH:$_entry"
  fi
done

# Render the plist template with node so values are XML-escaped.
LABEL="$LABEL" \
NODE="$NODE" \
LAUNCHER="$LAUNCHER" \
REPO="$REPO" \
LOG_DIR="$LOG_DIR" \
PATH="$DEDUPED_PATH" \
HOME="$HOME" \
ENV_FILE="$ENV_FILE" \
TEMPLATE="$TEMPLATE" \
PLIST="$PLIST" \
"$NODE" -e '
const fs = require("fs");
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\u0027/g, "&apos;");
}
const values = {
  LABEL: process.env.LABEL,
  NODE: process.env.NODE,
  LAUNCHER: process.env.LAUNCHER,
  REPO: process.env.REPO,
  LOG_DIR: process.env.LOG_DIR,
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  ENV_FILE: process.env.ENV_FILE
};
let text = fs.readFileSync(process.env.TEMPLATE, "utf8");
for (const key of Object.keys(values)) {
  const v = values[key];
  if (v === undefined) { console.error("missing value for placeholder " + key); process.exit(1); }
  text = text.split("{{" + key + "}}").join(esc(v));
}
if (/\{\{[A-Z_]+\}\}/.test(text)) { console.error("unreplaced placeholder remains in rendered plist"); process.exit(1); }
fs.writeFileSync(process.env.PLIST, text);
'

plutil -lint "$PLIST"

if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  sleep 1
fi
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl enable "$DOMAIN/$LABEL"

if wait_for_bridge_health; then
  pid_now="$(service_pid || true)"
  echo "OK gemini-bridge service running (label=$LABEL pid=${pid_now:-unknown} port=$PORT url=http://127.0.0.1:$PORT/v1/models)"
else
  echo "error: gemini-bridge did not answer http://127.0.0.1:$PORT/v1/models within 20s" >&2
  print_recent_logs 30
  exit 1
fi
