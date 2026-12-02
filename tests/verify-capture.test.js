#!/usr/bin/env node
// Covers verify-capture.js's strict path with committed fixtures: the archived 7.7 log is the
// capture, and each case writes the run.txt that goes beside it. The truthful record must pass;
// an altered hash, a record naming another capture, a record with an entry dropped, and no
// record at all must each fail. Nothing here touches the repo: the fixtures are built in a
// temp directory.
//
//   node tests/verify-capture.test.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TESTS = __dirname;
const REPO = path.resolve(TESTS, '..');
const VERIFIER = path.join(TESTS, 'verify-capture.js');
const LOG = path.join(REPO, 'logs', '7.7.0.10621-2026-12-02.log');
const HASHES = path.join(TESTS, 'autorun', 'script-hashes.txt');

let passed = 0;
let failed = 0;

function check(name, good, detail) {
  if (good) {
    passed++;
    console.log('ok   ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? ': ' + detail : ''));
  }
}

function recordedHashes() {
  return fs
    .readFileSync(HASHES, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const m = line.match(/^([0-9a-fA-F]{64})\s+(\S+)$/);
      if (!m) throw new Error('unreadable line in script-hashes.txt: ' + line);
      return { hash: m[1].toLowerCase(), name: m[2] };
    });
}

// A capture plus the run record that claims to have produced it.
function buildFixture(dir, opts) {
  fs.mkdirSync(dir, { recursive: true });
  const capture = path.join(dir, 'run-capture-7.7-1.3528.txt');
  fs.copyFileSync(LOG, capture);
  if (opts.record === false) return capture;

  const entries = recordedHashes();
  if (opts.alter) entries[0].hash = 'ff' + entries[0].hash.slice(2);
  if (opts.drop) entries.pop();
  const named = opts.nameOther ? path.join(dir, 'run-capture-other.txt') : capture;
  const record = [
    'preflight run record',
    'capture:                ' + named,
    'exit code:              0',
    'script hashes:          ' + entries.map((e) => e.hash + '  ' + e.name).join('; '),
  ];
  fs.writeFileSync(path.join(dir, 'run.txt'), record.join('\r\n') + '\r\n', 'utf8');
  return capture;
}

function verify(capture) {
  const result = spawnSync(process.execPath, [VERIFIER, '--capture', capture], { encoding: 'utf8' });
  return { code: result.status, out: (result.stdout || '') + (result.stderr || '') };
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-capture-test-'));
try {
  const truthful = buildFixture(path.join(sandbox, 'truthful'), {});
  const good = verify(truthful);
  check('truthful record: exit 0', good.code === 0, 'exit=' + good.code + '\n' + good.out);
  check('truthful record: the hashes are reported as matching', /ok {3}the run used the scripts script-hashes\.txt names/.test(good.out), good.out);
  check('truthful record: the driver hash is reported', /ok {3}the run recorded a driver hash: [0-9a-f]{64}/.test(good.out), good.out);
  check('truthful record: the capture is named back', /ok {3}the run record names this capture/.test(good.out), good.out);

  const altered = verify(buildFixture(path.join(sandbox, 'altered'), { alter: true }));
  check('altered hash in the record: exit 1', altered.code === 1, 'exit=' + altered.code);
  check('altered hash in the record: names both the expected and the recorded hash', /FAIL the run used the scripts script-hashes\.txt names: missing: [0-9a-f]{64} UEInfoScanner\.LUA; not in script-hashes\.txt: ff[0-9a-f]{62} UEInfoScanner\.LUA/.test(altered.out), altered.out);

  const wrongCapture = verify(buildFixture(path.join(sandbox, 'wrong-capture'), { nameOther: true }));
  check('record naming another capture: exit 1', wrongCapture.code === 1, 'exit=' + wrongCapture.code);
  check('record naming another capture: says which one it names', /FAIL the run record names this capture: it names .*run-capture-other\.txt/.test(wrongCapture.out), wrongCapture.out);

  const shortRecord = verify(buildFixture(path.join(sandbox, 'dropped'), { drop: true }));
  check('record missing an entry: exit 1', shortRecord.code === 1, 'exit=' + shortRecord.code);
  check('record missing an entry: names what is absent', /FAIL the run used the scripts script-hashes\.txt names: missing: [0-9a-f]{64} /.test(shortRecord.out), shortRecord.out);

  const noRecord = verify(buildFixture(path.join(sandbox, 'no-record'), { record: false }));
  check('no run record: exit 1', noRecord.code === 1, 'exit=' + noRecord.code);
  check('no run record: points at --sections-only', /FAIL the run record beside the capture exists: .*--sections-only/.test(noRecord.out), noRecord.out);

  const sectionsOnly = spawnSync(process.execPath, [VERIFIER, '--capture', path.join(REPO, 'logs', '7.7.0.10621-2026-12-02.log'), '--sections-only'], { encoding: 'utf8' });
  check('--sections-only still passes the archived log', sectionsOnly.status === 0, 'exit=' + sectionsOnly.status);
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}

console.log('');
if (failed) {
  console.log('FAILED ' + failed + ' of ' + (passed + failed) + ' checks');
  process.exitCode = 1;
} else {
  console.log('passed ' + passed + ', failed 0');
}
