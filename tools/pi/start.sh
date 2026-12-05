#!/bin/sh
# Balloon Patrol launcher for Raspberry Pi OS (desktop).
# Usage: ./start.sh          low detail (default, for the Pi 5)
#        ./start.sh high     full detail
set -eu
cd "$(dirname "$0")"

QUALITY="${1:-low}"
case "$QUALITY" in
  low|high) ;;
  *) echo "usage: $0 [low|high]" >&2; exit 2 ;;
esac

BROWSER="$(command -v chromium-browser || command -v chromium || true)"
if [ -z "$BROWSER" ]; then
  echo "Chromium not found: sudo apt install chromium-browser" >&2
  exit 1
fi

PORT=8765
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null' EXIT INT TERM
sleep 1

# A profile of its own makes this a separate Chromium instance, so it works
# (and the script waits for it) even when Chromium is already open.
"$BROWSER" --user-data-dir="$PWD/.chromium-profile" \
  --no-first-run --no-default-browser-check \
  --start-fullscreen --ignore-gpu-blocklist --autoplay-policy=no-user-gesture-required \
  "http://127.0.0.1:$PORT/index.html?quality=$QUALITY"
