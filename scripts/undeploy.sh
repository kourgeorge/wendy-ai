#!/usr/bin/env bash
# Stop the machine. Leaves store/ intact, so restarting resumes where it left off.
# Usage: ./scripts/undeploy.sh

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$ROOT/.vending.pid"
PORT="${PORT:-3002}"

if [ -f "$PID_FILE" ]; then
  kill "$(cat "$PID_FILE")" 2>/dev/null && echo "Stopped." || echo "Process already gone."
  rm -f "$PID_FILE"
else
  echo "No .vending.pid found."
fi

lsof -ti ":$PORT" | xargs kill -9 2>/dev/null || true
echo "Port $PORT is clear. State preserved in store/."
