#!/bin/bash
# End-to-end check: bridge up -> extension connected -> models -> one chat completion.
set -e

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BRIDGE_PORT=$(grep -E '^BRIDGE_PORT=' .env 2>/dev/null | head -n 1 | cut -d '=' -f2- || true)
BASE_URL="http://127.0.0.1:${BRIDGE_PORT:-8765}"
MODEL_ARG="${1:-}"

echo "=== gemini-bridge Docker diagnostics (${BASE_URL}) ==="

echo
echo "1. bridge status (/api/status)"
STATUS=$(curl -sf "${BASE_URL}/api/status" || true)
if [ -z "$STATUS" ]; then
    echo "ERROR: bridge is not reachable at ${BASE_URL}"
    exit 1
fi
echo "$STATUS"

CONNECTED=$(node -e "const d=JSON.parse(process.argv[1]); console.log(d.connected ? d.tabs.length : 0)" "$STATUS" 2>/dev/null || echo 0)
if [ "${CONNECTED:-0}" -gt 0 ] 2>/dev/null; then
    echo "OK: ${CONNECTED} webchat tab(s) connected"
else
    echo "WARN: no webchat tab connected yet. Open noVNC (http://127.0.0.1:6080) and sign in."
fi

echo
echo "2. models (/v1/models)"
curl -s "${BASE_URL}/v1/models"
echo

if [ -z "$MODEL_ARG" ]; then
    MODEL_ARG=$(node -e "const d=JSON.parse(process.argv[1]); const t=(d.tabs||[])[0]; if(!t){process.exit(0)} const m={'Gemini Enterprise':'gemini-enterprise','Gemini':'gemini-web','ChatGPT':'chatgpt-web','Claude':'claude-web'}; console.log(m[t.platform]||'gemini-web')" "$STATUS" 2>/dev/null || echo "gemini-web")
fi
MODEL_ARG="${MODEL_ARG:-gemini-web}"

echo
echo "3. chat completion (${MODEL_ARG})"
curl -s -X POST "${BASE_URL}/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"${MODEL_ARG}\",\"messages\":[{\"role\":\"user\",\"content\":\"Reply with one short sentence confirming the bridge is ready.\"}]}"
echo
