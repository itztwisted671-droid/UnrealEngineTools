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
# verify-capture.js judges a capture instead of a reader judging it: the archived 7.7 log is the
# fixture, so this fails if the doc stops naming a section the driver prints, or the hash file
# and the files it covers drift apart. This pass judges the sections alone; the strict pass below
# puts the provenance path through the same log.
# --claims holds the bullets under 5.4, 5.4.1 and 5.5 to the capture each quotes, so neither the
# prose nor the blocks and log can drift without this failing. --evidence says this capture is the log
# 5.4.1 quotes, so pointing the check at another log of the same shape fails instead of passing as
# that evidence.
"$run" verify-capture.js --capture ../logs/7.7.0.10621-2026-12-02.log --sections-only --claims --evidence
# The same log, judged strictly, so the doc-hash and provenance path runs here and not only under
# Windows PowerShell. It cannot pass: logs/ holds no run.txt, and a record is what ties a capture to
# the scripts and the prose it was taken against. So this asserts the refusal is exactly that one and
# that every content check held - if the record requirement stopped being checked, or the archived
# log stopped matching the doc, this fails instead of quietly passing.
fullmode=$(mktemp)
if "$run" verify-capture.js --capture ../logs/7.7.0.10621-2026-12-02.log > "$fullmode" 2>&1; then
  echo "full-mode: expected the missing-record refusal, but the pass succeeded" >&2
  cat "$fullmode" >&2
  rm -f "$fullmode"
  exit 1
fi
if [ "$(grep -c '^FAIL ' "$fullmode")" -ne 1 ] || ! grep -q '^FAIL the run record beside the capture exists: .*--sections-only' "$fullmode"; then
  echo "full-mode: expected exactly the missing-record failure, got:" >&2
  cat "$fullmode" >&2
  rm -f "$fullmode"
  exit 1
fi
echo "full-mode: the archived log passes every check but the one it cannot have (no run.txt beside it)"
rm -f "$fullmode"
# verify-capture.test.js builds a run record beside that same capture and covers the strict path:
# a truthful record passes; an altered hash, a dropped entry, a record naming another capture and
# no record at all each fail with the message that says why.
"$run" verify-capture.test.js
# The runner's own checks drive scan-mcc.ps1 end to end with stand-in processes and
# a stub Cheat Engine, so they need Windows PowerShell and nothing else.
if command -v powershell.exe >/dev/null 2>&1; then
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File autorun/scan-mcc.tests.ps1
else
  echo "SKIP autorun/scan-mcc.tests.ps1: needs powershell.exe (Windows)"
fi
