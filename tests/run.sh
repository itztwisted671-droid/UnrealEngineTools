#!/bin/sh
# Reproduce the pre-flight claims without Cheat Engine: installs the two dev
# dependencies if needed, checks the .LUA files parse, then runs the scenarios.
set -e
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  if command -v bun >/dev/null 2>&1; then
    bun install
  else
    npm install --no-audit --no-fund
  fi
fi
# node is the documented runtime, but bun runs both scripts as-is, so use it when
# node is not installed.
if command -v node >/dev/null 2>&1; then
  run=node
elif command -v bun >/dev/null 2>&1; then
  run=bun
else
  echo "tests/run.sh needs node or bun on PATH" >&2
  exit 1
fi
# syntax.js parses the .LUA files; --skip-parse keeps preflight.js from printing
# the same parse lines a second time.
"$run" syntax.js
"$run" preflight.js --skip-parse
