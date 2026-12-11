#!/bin/bash
set -e

# Wait for the Xvfb display.
for i in {1..30}; do
    [ -e /tmp/.X11-unix/X99 ] && break
    sleep 0.5
done

VNC_PASS="${noVNC_PASSWORD:-${NOVNC_PASSWORD:-}}"

# Trim whitespace and surrounding quotes.
VNC_PASS=$(echo "$VNC_PASS" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^["'"'"']//' -e 's/["'"'"']$//')

if [ -n "$VNC_PASS" ]; then
    echo "[start-vnc] password protection ENABLED"
    PASS_FILE="/tmp/.x11vnc_pass"
    printf "%s\n" "$VNC_PASS" > "$PASS_FILE"
    chmod 600 "$PASS_FILE"
    exec x11vnc -display :99 -forever -shared -rfbport 5900 -passwdfile "$PASS_FILE"
else
    # Safe only while docker-compose binds port 6080 to 127.0.0.1.
    # If you expose 6080 to a network, set noVNC_PASSWORD in deploy/.env first.
    echo "[start-vnc] WARNING: no noVNC_PASSWORD set — running with -nopw (safe only on 127.0.0.1)"
    exec x11vnc -display :99 -forever -nopw -shared -rfbport 5900
fi
