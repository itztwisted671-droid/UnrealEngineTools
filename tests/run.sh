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
# syntax.js parses the .LUA files; --skip-parse keeps preflight.js from printing
# the same parse lines a second time.
node syntax.js
node preflight.js --skip-parse
