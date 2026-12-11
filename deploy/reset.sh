#!/bin/bash
# Rebuild and restart the Docker + noVNC headless container.
set -e

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -f .env ] && [ -f .env.example ]; then
    cp .env.example .env
    echo "[init] created deploy/.env from .env.example"
fi

BRIDGE_PORT=$(grep -E '^BRIDGE_PORT=' .env 2>/dev/null | head -n 1 | cut -d '=' -f2- || true)
NOVNC_PORT=$(grep -E '^NOVNC_PORT=' .env 2>/dev/null | head -n 1 | cut -d '=' -f2- || true)
BRIDGE_PORT="${BRIDGE_PORT:-8765}"
NOVNC_PORT="${NOVNC_PORT:-6080}"

echo "=== gemini-bridge: rebuild & start ==="

if [ "$1" == "--clean" ]; then
    echo "[clean] stopping containers and wiping chrome-data profile..."
    docker compose down -v 2>/dev/null || true
    rm -rf chrome-data/* 2>/dev/null || true
else
    echo "stopping existing containers..."
    docker compose down 2>/dev/null || true
fi

mkdir -p chrome-data
rm -f chrome-data/Singleton* chrome-data/Default/Singleton* 2>/dev/null || true
chmod +x start-browser.sh start-vnc.sh reset.sh test.sh 2>/dev/null || true

echo "building image and launching container..."
docker compose up -d --build --force-recreate

echo "waiting for bridge on 127.0.0.1:${BRIDGE_PORT}..."
for i in {1..20}; do
    if curl -sf "http://127.0.0.1:${BRIDGE_PORT}/api/status" > /dev/null 2>&1; then
        break
    fi
    sleep 1
done

echo "bridge status:"
curl -s "http://127.0.0.1:${BRIDGE_PORT}/api/status" || echo "(still starting)"
echo ""

cat <<NOTE

=== gemini-bridge container running ===

1. Open noVNC to sign in once (session persists in deploy/chrome-data/):
   - Local machine:  http://127.0.0.1:${NOVNC_PORT}
   - Remote server:  ssh -L ${NOVNC_PORT}:127.0.0.1:${NOVNC_PORT} <you>@<server>
                     then open http://127.0.0.1:${NOVNC_PORT}
2. Sign in to your webchat tab(s) (Gemini Enterprise, Gemini, ChatGPT, Claude)
   and leave the tab(s) open — you can close the noVNC browser tab afterwards.
3. Control Panel PWA: http://127.0.0.1:${BRIDGE_PORT}/
4. Verify end-to-end: ./test.sh
NOTE
