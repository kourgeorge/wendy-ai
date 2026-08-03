#!/usr/bin/env bash
# Render the storefront components to static markup and assert on the result.
#
# The JSX has to be bundled first, and the bundle has to land inside web/ so that
# node resolves react from web/node_modules. React itself stays external so
# react-dom/server keeps its real node built-ins.

set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BUNDLE="web/.render.test.mjs"

web/node_modules/.bin/esbuild tests/render.test.jsx \
  --bundle \
  --platform=node \
  --format=esm \
  --outfile="$BUNDLE" \
  '--external:node:*' \
  --external:react \
  '--external:react/*' \
  --external:react-dom \
  '--external:react-dom/*' \
  --jsx=automatic \
  --loader:.css=empty \
  --log-level=warning

node --test "$BUNDLE"
STATUS=$?

rm -f "$BUNDLE"
exit $STATUS
