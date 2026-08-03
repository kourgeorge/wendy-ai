#!/usr/bin/env bash
# Build the storefront and start the machine in the background.
#
# The machine's state lives in store/ and is NOT touched by a redeploy — the
# balance, accounts, and day counter all survive. Delete store/ to start a new
# machine from scratch.
#
# Usage: ./scripts/deploy.sh
# Stop:  ./scripts/undeploy.sh

set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$ROOT/.vending.pid"
PORT="${PORT:-3002}"

cd "$ROOT"

if [ ! -f config.json ]; then
  echo "config.json is missing. Copy config.example.json and fill in your API keys."
  exit 1
fi

FRESH=0
if [ ! -f "$ROOT/store/machine.json" ]; then FRESH=1; fi

# Stop whatever is already running.
if [ -f "$PID_FILE" ]; then
  kill "$(cat "$PID_FILE")" 2>/dev/null || true
  rm -f "$PID_FILE"
fi
lsof -ti ":$PORT" | xargs kill -9 2>/dev/null || true

echo "[$(date '+%H:%M:%S')] Installing dependencies..."
npm install --silent
npm --prefix web install --silent

echo "[$(date '+%H:%M:%S')] Building storefront..."
npm run build --silent

echo "[$(date '+%H:%M:%S')] Starting..."
PORT="$PORT" nohup node server/index.js > server.log 2>&1 &
echo $! > "$PID_FILE"

sleep 2
if kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "[$(date '+%H:%M:%S')] Running on http://0.0.0.0:$PORT (PID $(cat "$PID_FILE"))"
  echo "[$(date '+%H:%M:%S')] Log: server.log | Stop: ./scripts/undeploy.sh"
  if [ "$FRESH" = "1" ]; then
    echo "[$(date '+%H:%M:%S')] New machine — it stocks itself on the first cycle (about a minute)."
  fi
else
  echo "[$(date '+%H:%M:%S')] Failed to start — check server.log"
  tail -20 server.log
  exit 1
fi
