#!/usr/bin/env node
// Judges a pre-flight capture by check instead of by reading it:
//   * every section that PREFLIGHT_VERIFY.md 5.4 and 5.5 record is present in the capture;
//   * the capture ends with done, so a truncated log cannot look like a pass;
//   * script-hashes.txt still matches the files it names;
//   * the run record beside the capture carries those same hashes, which is what ties the
//     capture - driver included - to the scripts the file describes.
//
//   node tests/verify-capture.js --capture logs/7.7.0.10621-2026-12-02.log --sections-only
//   node tests/verify-capture.js --capture "%TEMP%\ue-preflight\run-capture-7.7-1.3528.txt"
//
// Exit 0 when the capture passes, 1 when it does not, 2 on bad usage.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const DOC = path.join(REPO, 'PREFLIGHT_VERIFY.md');
const HASHES = path.join(REPO, 'tests', 'autorun', 'script-hashes.txt');

let passed = 0;
let failed = 0;

function pass(name, detail) {
  passed++;
  console.log('ok   ' + name + (detail ? ': ' + detail : ''));
}

function fail(name, detail) {
  failed++;
  console.log('FAIL ' + name + (detail ? ': ' + detail : ''));
}

function check(name, good, detail) {
  if (good) pass(name, detail);
  else fail(name, detail);
}

function usage() {
  console.log('usage: node tests/verify-capture.js --capture <file> [--run <run.txt>] [--sections-only]');
  console.log('       --capture       the run-capture-*.txt to judge');
  console.log('       --run           the run.txt it belongs to (default: run.txt beside the capture)');
  console.log('       --sections-only judge the sections and the hash file, not the capture\'s provenance');
  console.log('       --claims        hold the log to the bullets under 5.4.1');
  console.log('       --doc, --hashes override PREFLIGHT_VERIFY.md and script-hashes.txt');
}

// A capture line that carries a value the doc quotes: keep the label only, so the value is
// free to differ between builds. Indented rows are values of the section above them, and
// [print]/[messageDialog] text changes per build, so neither is required on its own.
function markerOf(line) {
  if (!line || /^\s/.test(line)) return null;
  const text = line.replace(/\s+$/, '');
  if (!text) return null;
  if (/^\[(print|messageDialog)\]/.test(text)) return null;
  const arrow = text.match(/^(.+?) -> /);
  if (arrow) return arrow[1] + ' ->';
  const eq = text.indexOf('=');
  if (eq !== -1) return text.slice(0, eq + 1);
  return text;
}

// Sections 5.4 and 5.5 (and 5.4.1, which has no block of its own) in doc order, deduplicated.
function sectionMarkers(text) {
  const lines = text.split(/\r?\n/);
  const markers = [];
  let inSection = false;
  let inFence = false;
  for (const line of lines) {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      inSection = /^5\.(4|5)(\s|\.|$)/.test(heading[1].trim());
      inFence = false;
      continue;
    }
    if (!inSection) continue;
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) continue;
    const marker = markerOf(line);
    if (marker && !markers.includes(marker)) markers.push(marker);
  }
  return markers;
}

// The bullets under 5.4.1, with the '- ' removed: each says what the committed 7.7 log shows.
function claimBullets(text) {
  const bullets = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      inSection = /^5\.4\.1(\s|$)/.test(heading[1].trim());
      continue;
    }
    if (inSection && /^-\s+/.test(line)) bullets.push(line.replace(/^-\s+/, ''));
  }
  return bullets;
}

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

// Reads the 5.4.1 prose and holds the log to it, so a rewrite of either side has to agree with
// the other. A self-test row is a member listing ('[print]   name   present'); the advisory note
// that mentions a name is not a row, which is the distinction the first bullet draws.
function checkClaims(lines, bullets) {
  if (!bullets.length) {
    fail('PREFLIGHT_VERIFY.md 5.4.1 still has bullets to check', 'no bullets under 5.4.1');
    return;
  }
  const isRow = (line) => /^\[print\]\s+\S+\s+(present|MISSING|unknown)$/.test(line);
  const isGuard = (line) => /^(scanner|dissect) guard ->/.test(line);

  for (const bullet of bullets) {
    const negative = bullet.match(/No `([A-Za-z0-9_]+)` row, and no guard line naming it/i);
    if (negative) {
      const name = negative[1];
      const rows = lines.filter((line) => isRow(line) && line.includes(name));
      const guards = lines.filter((line) => isGuard(line) && line.includes(name));
      const advice = lines.filter((line) => /^\[print\]/.test(line) && !isRow(line) && line.includes(name));
      check('5.4.1: no self-test row for ' + name, rows.length === 0, rows.join(' | '));
      check('5.4.1: no guard line naming ' + name, guards.length === 0, guards.join(' | '));
      check('5.4.1: an advisory line mentions ' + name + ' instead', advice.length > 0, advice.length > 0 ? '' : 'no such line');
    }

    const guards = bullet.match(/Both guard lines read `([^`]+)`/i);
    if (guards) {
      const want = guards[1];
      const scanner = lines.find((line) => line.startsWith('scanner guard -> '));
      const dissect = lines.find((line) => line.startsWith('dissect guard -> '));
      check('5.4.1: the scanner guard reads ' + want, Boolean(scanner) && scanner.endsWith('-> ' + want), scanner || 'no scanner guard line');
      check('5.4.1: the dissect guard reads ' + want, Boolean(dissect) && dissect.endsWith('-> ' + want), dissect || 'no dissect guard line');
    }

    const counted = bullet.match(/(\w+) `present` rows/i);
    if (counted && NUMBERS[counted[1].toLowerCase()]) {
      const want = NUMBERS[counted[1].toLowerCase()];
      const got = lines.filter((line) => /^\s+\S+\s+present$/.test(line)).length;
      check('5.4.1: ' + want + ' present rows', got === want, got === want ? '' : 'the log has ' + got);
    }

    // Every backticked literal that looks like a capture line has to be in the log. Values the
    // prose only mentions as the old reading ('instead of `true / true`') carry no '=' and are
    // skipped, since nothing in this log should contain them.
    for (const literal of [...bullet.matchAll(/`([^`]+)`/g)].map((m) => m[1])) {
      if (!literal.includes('=')) continue;
      const found = lines.some((line) => line.includes(literal));
      check('5.4.1: the log has ' + literal, found, found ? '' : 'not in the log');
    }
  }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// <hash>  <name>, '#' comments and blank lines skipped.
function readHashes(hashesPath) {
  let text;
  try {
    text = fs.readFileSync(hashesPath, 'utf8');
  } catch (err) {
    fail('script-hashes.txt is readable', hashesPath + ': ' + err.message);
    return [];
  }
  const entries = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([0-9a-fA-F]{64})\s+(\S+)$/);
    if (!m) {
      fail('script-hashes.txt lines are <sha256>  <name>', 'cannot read: ' + line);
      continue;
    }
    entries.push({ hash: m[1].toLowerCase(), name: m[2] });
  }
  if (!entries.length) fail('script-hashes.txt lists hashes', 'no entries in ' + hashesPath);
  return entries;
}

// The same list as recorded in run.txt, where entries are joined with '; '.
function parseRecordedHashes(value) {
  const entries = [];
  for (const part of String(value || '').split(';')) {
    const m = part.trim().match(/^([0-9a-fA-F]{64})\s+(\S+)$/);
    if (m) entries.push({ hash: m[1].toLowerCase(), name: m[2] });
  }
  return entries;
}

// run.txt writes '{key,-24}{value}', so the key ends at the first colon.
function readRecord(recordPath) {
  const record = {};
  for (const line of fs.readFileSync(recordPath, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim() === 'preflight run record') continue;
    const m = line.match(/^([^:]+):\s+(.*)$/);
    if (m) record[m[1].trim()] = m[2].trim();
  }
  return record;
}

function samePath(a, b) {
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '');
  if (process.platform === 'win32') return norm(a).toLowerCase() === norm(b).toLowerCase();
  return norm(a) === norm(b);
}

function main(argv) {
  const args = { capture: null, run: null, sectionsOnly: false, claims: false, doc: DOC, hashes: HASHES };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--capture') args.capture = argv[++i];
    else if (arg === '--run') args.run = argv[++i];
    else if (arg === '--sections-only') args.sectionsOnly = true;
    else if (arg === '--claims') args.claims = true;
    else if (arg === '--doc') args.doc = argv[++i];
    else if (arg === '--hashes') args.hashes = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      usage();
      return 0;
    } else {
      console.error('unknown argument: ' + arg);
      usage();
      return 2;
    }
  }
  if (!args.capture) {
    console.error('--capture is required');
    usage();
    return 2;
  }
  const capturePath = path.resolve(args.capture);
  if (!fs.existsSync(capturePath)) {
    console.error('no capture at ' + capturePath);
    return 2;
  }
  const name = path.basename(capturePath);

  // --- sections the doc requires ------------------------------------------
  let docText = '';
  try {
    docText = fs.readFileSync(args.doc, 'utf8');
  } catch (err) {
    console.error('cannot read ' + args.doc + ': ' + err.message);
    return 2;
  }
  const markers = sectionMarkers(docText);
  check('PREFLIGHT_VERIFY.md 5.4 and 5.5 quote the capture sections', markers.length > 0, markers.length + ' sections');

  const lines = fs.readFileSync(capturePath, 'utf8').split(/\r?\n/).map((l) => l.replace(/\s+$/, ''));
  const missing = markers.filter((marker) => !lines.some((line) => line.startsWith(marker)));
  check('the capture has every required section', missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : markers.length + ' sections');

  const lastLine = lines.filter((line) => line.trim()).pop() || '';
  check('the capture ends with done', lastLine === 'done', lastLine === 'done' ? '' : 'last line: ' + lastLine);

  // --- what 5.4.1 says this log shows ---------------------------------------
  if (args.claims) checkClaims(lines, claimBullets(docText));

  // --- the hashes it claims ------------------------------------------------
  const expected = readHashes(args.hashes);
  const stale = [];
  for (const entry of expected) {
    const file = path.join(REPO, entry.name);
    let got = null;
    try {
      got = sha256(file);
    } catch (err) {
      got = null;
    }
    if (got === entry.hash) pass('hash matches the file: ' + entry.name);
    else stale.push(entry.name + (got ? ' (' + got.slice(0, 12) + '… now)' : ' (no file at ' + file + ')'));
  }
  check('every hash matches the file it names', stale.length === 0 && expected.length > 0, stale.join(', ') || expected.length + ' files');
  const driverEntry = expected.find((e) => e.name.endsWith('preflight_driver.lua'));
  check('script-hashes.txt covers the driver', Boolean(driverEntry), driverEntry ? driverEntry.name : 'no preflight_driver.lua entry');

  // --- which run produced it -----------------------------------------------
  if (!args.sectionsOnly) {
    const runPath = args.run ? path.resolve(args.run) : path.join(path.dirname(capturePath), 'run.txt');
    if (!fs.existsSync(runPath)) {
      fail('the run record beside the capture exists', 'no ' + runPath + '; pass --run to name it, or --sections-only to judge the sections alone');
    } else {
      const record = readRecord(runPath);
      const recorded = record['capture'];
      if (!recorded) fail('the run record names this capture', 'no capture line in ' + path.basename(runPath));
      else check('the run record names this capture', samePath(recorded, capturePath), samePath(recorded, capturePath) ? name : 'it names ' + recorded);

      const told = parseRecordedHashes(record['script hashes']);
      if (!told.length) {
        fail('the run record carries the script hashes', 'no script hashes line in ' + path.basename(runPath) + ' (scan-mcc.ps1 writes it; a run made before that does not have one)');
      } else {
        const key = (e) => e.hash + ' ' + e.name;
        const want = expected.map(key).sort();
        const have = told.map(key).sort();
        const absent = want.filter((k) => !have.includes(k));
        const extra = have.filter((k) => !want.includes(k));
        const good = absent.length === 0 && extra.length === 0 && want.length > 0;
        check('the run used the scripts script-hashes.txt names', good, good ? told.length + ' hashes' : [absent.length ? 'missing: ' + absent.join(', ') : '', extra.length ? 'not in script-hashes.txt: ' + extra.join(', ') : ''].filter(Boolean).join('; '));
        const toldDriver = told.find((e) => e.name.endsWith('preflight_driver.lua'));
        check('the run recorded a driver hash', Boolean(toldDriver), toldDriver ? toldDriver.hash : 'no driver entry on the run record');
      }
    }
  } else {
    console.log('note: --sections-only, so nothing ties this capture to the hashes');
  }

  const total = passed + failed;
  console.log('');
  if (failed) {
    console.log('FAILED ' + failed + ' of ' + total + ' checks');
    return 1;
  }
  console.log('capture verified: ' + name + ', ' + total + ' checks passed');
  return 0;
}

process.exitCode = main(process.argv.slice(2));
