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
const crypto = require('crypto');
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

// Every check name that ran somewhere in this suite, and the subset a fixture made fail. The
// meta-check at the end fails on any name in `known` that `madeToFail` does not hold: a check that
// only ever passes is indistinguishable from one that tests nothing, which is how a check reading
// undefined capture groups kept passing.
const known = new Set();
const madeToFail = new Set();
const reachedSites = new Set();

function recordNames(result) {
  const line = (result.out || '').split(/\r?\n/).find((l) => l.startsWith('#names '));
  const judged = line ? JSON.parse(line.slice('#names '.length)) : { passed: [], failed: [], sites: [] };
  for (const n of judged.passed) known.add(n);
  for (const n of judged.failed) {
    known.add(n);
    madeToFail.add(n);
  }
  for (const site of judged.sites || []) reachedSites.add(site);
  result.failedNames = judged.failed;
  return result;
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

// The hash of the prose a truthful record has to name.
function docHash() {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, 'PREFLIGHT_VERIFY.md'))).digest('hex');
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
  if (opts.dropDriver) {
    const kept = entries.filter((e) => !e.name.endsWith('preflight_driver.lua'));
    entries.length = 0;
    entries.push(...kept);
  }
  const named = opts.nameOther ? path.join(dir, 'run-capture-other.txt') : capture;
  const record = ['preflight run record'];
  if (!opts.noCapture) record.push('capture:                ' + named);
  record.push('exit code:              0');
  if (!opts.noScriptHashes) record.push('script hashes:          ' + entries.map((e) => e.hash + '  ' + e.name).join('; '));
  if (!opts.docDrop) {
    const hash = docHash();
    record.push('doc sha256:             ' + (opts.docAlter ? 'ff' + hash.slice(2) : hash) + '  PREFLIGHT_VERIFY.md');
  }
  fs.writeFileSync(path.join(dir, 'run.txt'), record.join('\r\n') + '\r\n', 'utf8');
  return capture;
}

function verify(capture) {
  const result = spawnSync(process.execPath, [VERIFIER, '--capture', capture], { encoding: 'utf8', env: { ...process.env, VERIFY_CAPTURE_JSON: '1' } });
  return recordNames({ code: result.status, out: (result.stdout || '') + (result.stderr || '') });
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-capture-test-'));
try {
  const truthful = buildFixture(path.join(sandbox, 'truthful'), {});
  const good = verify(truthful);
  check('truthful record: exit 0', good.code === 0, 'exit=' + good.code + '\n' + good.out);
  check('truthful record: the hashes are reported as matching', /ok {3}the run used the scripts script-hashes\.txt names/.test(good.out), good.out);
  check('truthful record: the driver hash is reported', /ok {3}the run recorded a driver hash: [0-9a-f]{64}/.test(good.out), good.out);
  check('truthful record: the capture is named back', /ok {3}the run record names this capture/.test(good.out), good.out);
  check('truthful record: the doc hash is compared', /ok {3}the run record's doc hash matches the prose it was judged against: [0-9a-f]{12}/.test(good.out), good.out);

  const altered = verify(buildFixture(path.join(sandbox, 'altered'), { alter: true }));
  check('altered hash in the record: exit 1', altered.code === 1, 'exit=' + altered.code);
  check('altered hash in the record: names both the expected and the recorded hash', /FAIL the run used the scripts script-hashes\.txt names: missing: [0-9a-f]{64} UEInfoScanner\.LUA; not in script-hashes\.txt: ff[0-9a-f]{62} UEInfoScanner\.LUA/.test(altered.out), altered.out);

  const wrongCapture = verify(buildFixture(path.join(sandbox, 'wrong-capture'), { nameOther: true }));
  check('record naming another capture: exit 1', wrongCapture.code === 1, 'exit=' + wrongCapture.code);
  check('record naming another capture: says which one it names', /FAIL the run record names this capture: it names .*run-capture-other\.txt/.test(wrongCapture.out), wrongCapture.out);

  const shortRecord = verify(buildFixture(path.join(sandbox, 'dropped'), { drop: true }));
  check('record missing an entry: exit 1', shortRecord.code === 1, 'exit=' + shortRecord.code);
  check('record missing an entry: names what is absent', /FAIL the run used the scripts script-hashes\.txt names: missing: [0-9a-f]{64} /.test(shortRecord.out), shortRecord.out);

  const otherDoc = verify(buildFixture(path.join(sandbox, 'other-doc'), { docAlter: true }));
  check('a record naming another doc revision: exit 1', otherDoc.code === 1, 'exit=' + otherDoc.code);
  check('a record naming another doc revision: names both hashes', /FAIL the run record's doc hash matches the prose it was judged against: records ff[0-9a-f]{10}…, read [0-9a-f]{12}…/.test(otherDoc.out), otherDoc.out);

  const noDoc = verify(buildFixture(path.join(sandbox, 'no-doc-hash'), { docDrop: true }));
  check('a record with no doc hash: exit 1', noDoc.code === 1, 'exit=' + noDoc.code);
  check('a record with no doc hash: says what is missing', /FAIL the run record's doc hash matches the prose it was judged against: no doc sha256 line/.test(noDoc.out), noDoc.out);

  const noRecord = verify(buildFixture(path.join(sandbox, 'no-record'), { record: false }));
  check('no run record: exit 1', noRecord.code === 1, 'exit=' + noRecord.code);
  check('no run record: points at --sections-only', /FAIL the run record beside the capture exists: .*--sections-only/.test(noRecord.out), noRecord.out);

  const sectionsOnly = spawnSync(process.execPath, [VERIFIER, '--capture', path.join(REPO, 'logs', '7.7.0.10621-2026-12-02.log'), '--sections-only'], { encoding: 'utf8' });
  check('--sections-only still passes the archived log', sectionsOnly.status === 0, 'exit=' + sectionsOnly.status);

  // --- 5.4.1's claims, held to the committed log ----------------------------
  const docText = fs.readFileSync(path.join(REPO, 'PREFLIGHT_VERIFY.md'), 'utf8');

  function claims(docPath) {
    const result = spawnSync(process.execPath, [VERIFIER, '--capture', LOG, '--sections-only', '--claims', '--evidence', '--doc', docPath], { encoding: 'utf8', env: { ...process.env, VERIFY_CAPTURE_JSON: '1' } });
    return recordNames({ code: result.status, out: (result.stdout || '') + (result.stderr || '') });
  }

  // A copy of the doc with one claim rewritten, to prove the check reads the prose.
  function rewritten(name, from, to) {
    const dir = path.join(sandbox, name);
    fs.mkdirSync(dir, { recursive: true });
    if (!docText.includes(from)) throw new Error('PREFLIGHT_VERIFY.md no longer says: ' + from);
    const file = path.join(dir, 'PREFLIGHT_VERIFY.md');
    fs.writeFileSync(file, docText.replace(from, to), 'utf8');
    return file;
  }

  const agreement = claims(path.join(REPO, 'PREFLIGHT_VERIFY.md'));
  check('5.4.1: the committed doc and log agree', agreement.code === 0, 'exit=' + agreement.code + '\n' + agreement.out);
  check('5.4.1: both guards are checked against the log', /ok {3}5\.4\.1: the scanner guard reads true \/ nil/.test(agreement.out), agreement.out);
  check('5.4.1: the log it names is checked, not assumed', /ok {3}5\.4\.1: the log it names is the one being judged: logs\/7\.7\.0\.10621-2026-12-02\.log/.test(agreement.out), agreement.out);

  // --- the marker list is pinned, not derived from the doc -------------------
  check('the doc quotes every pinned marker', /ok {3}the doc quotes every marker a capture must have: 17 markers/.test(agreement.out), agreement.out);
  // A line dropped from the block and from the capture together used to shrink the requirement and
  // still pass; with the list pinned in the verifier, both sides are judged against it.
  const cutDoc = path.join(sandbox, 'cut-marker', 'PREFLIGHT_VERIFY.md');
  const cutLog = path.join(sandbox, 'cut-marker', 'cut-capture.txt');
  fs.mkdirSync(path.dirname(cutDoc), { recursive: true });
  fs.writeFileSync(cutDoc, docText.replace(/\r?\n *dialogs total=[^\r\n]*/g, ''), 'utf8');
  fs.writeFileSync(cutLog, fs.readFileSync(LOG, 'utf8').replace(/^dialogs total=[^\r\n]*\r?\n/m, ''), 'utf8');
  const cut = spawnSync(process.execPath, [VERIFIER, '--capture', cutLog, '--sections-only', '--doc', cutDoc], { encoding: 'utf8' });
  const cutOut = (cut.stdout || '') + (cut.stderr || '');
  check('a marker dropped from both the doc and the capture still fails', cut.status === 1, 'exit=' + cut.status + '\n' + cutOut);
  check('the pinned list names the marker the capture lost', /FAIL the capture has every required section: missing: dialogs total=/.test(cutOut), cutOut);
  check('and names the marker the doc lost', /FAIL the doc quotes every marker a capture must have: missing: dialogs total=/.test(cutOut), cutOut);

  // --- a block with no committed log has to say so -------------------------
  check('5.4 declares its block unbacked', /ok {3}5\.4: a section with no committed log is marked unbacked/.test(agreement.out), agreement.out);
  check('5.5 declares its block unbacked', /ok {3}5\.5: a section with no committed log is marked unbacked/.test(agreement.out), agreement.out);
  check('5.4.1 does not, since its log is in the repo', /ok {3}5\.4\.1: a section with a committed log is not marked unbacked/.test(agreement.out), agreement.out);

  const unmarked = claims(rewritten('unmarked-55', '**Unbacked:** the same holds for this run — it happened and was read off the console, but its log was not kept, so the lines below are a transcription that no file in the repo backs.', 'The lines below are a transcription of the console.'));
  check('a block that drops its marker fails', unmarked.code === 1, 'exit=' + unmarked.code);
  check('it says the section is unbacked and does not say so', /FAIL 5\.5: a section with no committed log is marked unbacked: names no log and carries no \*\*Unbacked:\*\* line/.test(unmarked.out), unmarked.out);

  // The other direction: a section that names a log in the repo may not dress as unbacked evidence.
  const markedBacked = claims(rewritten('marked-backing', 'It is not quoted a second time; against the block above it differs only here:', 'It is not quoted a second time; against the block above it differs only here:\n\n**Unbacked:** this section has a log behind it, so this line is wrong.'));
  check('a section with a log cannot claim to be unbacked', markedBacked.code === 1, 'exit=' + markedBacked.code);
  check('it names the log the repo holds', /FAIL 5\.4\.1: a section with a committed log is not marked unbacked: marked, but logs\/7\.7\.0\.10621-2026-12-02\.log is in the repo/.test(markedBacked.out), markedBacked.out);

  // A heading is a signal too: "Measured" above a block marked unbacked promises a capture the
  // marker says does not exist, so the two cannot both stand.
  check('the headings in the doc agree with the markers', /ok {3}5\.4: a section headed Measured does not carry an unbacked block/.test(agreement.out), agreement.out);
  const measuredHeading = claims(rewritten('measured-heading', '### 5.4 Transcribed: Cheat Engine 7.7.0.10621', '### 5.4 Measured: Cheat Engine 7.7.0.10621'));
  check('a Measured heading over an unbacked block fails', measuredHeading.code === 1, 'exit=' + measuredHeading.code);
  check('the heading is the only check it breaks', (measuredHeading.out.match(/^FAIL /gm) || []).length === 1, (measuredHeading.out.match(/^FAIL .*/gm) || []).join(' | '));
  check('it quotes the heading it refused', /FAIL 5\.4: a section headed Measured does not carry an unbacked block: heading "5\.4 Measured: Cheat Engine 7\.7\.0\.10621" above a block marked \*\*Unbacked:\*\*/.test(measuredHeading.out), measuredHeading.out);

  // A sentence citing a section as measured makes the heading's claim from further away.
  check('no line in the doc calls an unbacked section measured', /ok {3}no prose calls an unbacked section measured/.test(agreement.out), agreement.out);
  const measuredCitation = claims(rewritten('measured-citation', 'Transcribed from the 7.7.0.10621 console (5.4)', 'Measured on 7.7.0.10621 (5.4)'));
  check('a sentence citing 5.4 as measured fails', measuredCitation.code === 1, 'exit=' + measuredCitation.code);
  check('the citation is the only check it breaks', (measuredCitation.out.match(/^FAIL /gm) || []).length === 1, (measuredCitation.out.match(/^FAIL .*/gm) || []).join(' | '));
  check('it names the line and the section', /FAIL no prose calls an unbacked section measured: line \d+ calls 5\.4 measured, but that block is \*\*Unbacked:\*\*/.test(measuredCitation.out), measuredCitation.out);

  // A bare reference after a word that points counts too: "measured in 5.5" is the same claim.
  const bareCitation = claims(rewritten('measured-bare', '5.5 is that run on 7.5 as transcribed, where the same list reports every API missing.', 'the same list was measured in 5.5, where it reports every API missing.'));
  check('a bare "measured in 5.5" fails', bareCitation.code === 1, 'exit=' + bareCitation.code);
  check('the bare reference is the only check it breaks', (bareCitation.out.match(/^FAIL /gm) || []).length === 1, (bareCitation.out.match(/^FAIL .*/gm) || []).join(' | '));
  check('it names the line and 5.5', /FAIL no prose calls an unbacked section measured: line \d+ calls 5\.5 measured/.test(bareCitation.out), bareCitation.out);

  // Prose wraps at the window edge, so the claim is judged over the paragraph: "measured on 7.5"
  // ending a line and "in 5.5" starting the next is one sentence, not two harmless ones.
  const wrappedFile = rewritten('measured-wrapped', '5.5 is that run on 7.5 as transcribed, where the same list reports every API missing.', 'the same list was measured on 7.5\nin 5.5, where it reports every API missing.');
  const citationLine = fs.readFileSync(wrappedFile, 'utf8').split(/\r?\n/).findIndex((line) => line.includes('in 5.5, where')) + 1;
  const wrappedCitation = claims(wrappedFile);
  check('a citation wrapped across a line break fails', wrappedCitation.code === 1, 'exit=' + wrappedCitation.code);
  check('the wrapped citation is the only check it breaks', (wrappedCitation.out.match(/^FAIL /gm) || []).length === 1, (wrappedCitation.out.match(/^FAIL .*/gm) || []).join(' | '));
  check('it names the line the citation is on, not the paragraph start', new RegExp('FAIL no prose calls an unbacked section measured: line ' + citationLine + ' calls 5\\.5 measured').test(wrappedCitation.out), 'wanted line ' + citationLine + '\n' + wrappedCitation.out);

  // The same log under another name is not the file 5.4.1 quotes, even though every line matches.
  const renamed = path.join(sandbox, 'renamed-capture.txt');
  fs.copyFileSync(LOG, renamed);
  const misnamed = spawnSync(process.execPath, [VERIFIER, '--capture', renamed, '--sections-only', '--claims', '--evidence'], { encoding: 'utf8', env: { ...process.env, VERIFY_CAPTURE_JSON: '1' } });
  const misnamedOut = (misnamed.stdout || '') + (misnamed.stderr || '');
  recordNames({ code: misnamed.status, out: misnamedOut });
  check('a capture under another name fails the evidence check', misnamed.status === 1, 'exit=' + misnamed.status + '\n' + misnamedOut);
  check('it says which file the doc names', /FAIL 5\.4\.1: the log it names is the one being judged: the doc names logs\/7\.7\.0\.10621-2026-12-02\.log, this is renamed-capture\.txt/.test(misnamedOut), misnamedOut);

  // --evidence answers a question only --claims asks: alone it is refused, not silently ignored.
  const loneEvidence = spawnSync(process.execPath, [VERIFIER, '--capture', LOG, '--sections-only', '--evidence'], { encoding: 'utf8' });
  const loneOut = (loneEvidence.stdout || '') + (loneEvidence.stderr || '');
  check('a lone --evidence is refused', loneEvidence.status === 2, 'exit=' + loneEvidence.status + '\n' + loneOut);
  check('it says --evidence needs --claims', /--evidence needs --claims/.test(loneOut), loneOut);

  // The other end of the evidence check: 5.4.1 that names no log has nothing to hold the claims to.
  // Dropping the name also makes the section unbacked, so the copy carries the marker it then owes -
  // otherwise this would fail twice and stop isolating the evidence check.
  const unnamed = claims(rewritten('no-named-log', 'the log is `logs/7.7.0.10621-2026-12-02.log`, committed under the hashes in `tests/autorun/script-hashes.txt`', 'the log is the committed capture, under the hashes in `tests/autorun/script-hashes.txt`\n\n**Unbacked:** this copy names no capture, so it is marked as the rule requires.'));
  check('a 5.4.1 that names no log fails', unnamed.code === 1, 'exit=' + unnamed.code);
  check('that is the only check it breaks', (unnamed.out.match(/^FAIL /gm) || []).length === 1, (unnamed.out.match(/^FAIL .*/gm) || []).join(' | '));
  check('it says the section names no log', /FAIL 5\.4\.1 names the log it quotes: no `\.\.\.log` literal under 5\.4\.1/.test(unnamed.out), unnamed.out);

  // 5.4 mentions `dialogs total=0` in a reading note too, so the anchor is the 5.4.1 sentence.
  const wrongDialogs = claims(rewritten('wrong-dialogs', '`dialogs total=0`. The zero in the block above', '`dialogs total=1`. The zero in the block above'));
  check('5.4.1: a rewritten dialogs claim fails', wrongDialogs.code === 1, 'exit=' + wrongDialogs.code);
  check('5.4.1: it names the claim that lost', /FAIL 5\.4\.1: the log has dialogs total=1/.test(wrongDialogs.out), wrongDialogs.out);

  const wrongGuards = claims(rewritten('wrong-guards', 'Both guard lines read `true / nil`', 'Both guard lines read `true / true`'));
  check('5.4.1: a rewritten guard reading fails', wrongGuards.code === 1, 'exit=' + wrongGuards.code);
  check('5.4.1: it says what the guard really reads', /FAIL 5\.4\.1: the scanner guard reads true \/ true: reads true \/ nil/.test(wrongGuards.out), wrongGuards.out);

  const wrongCount = claims(rewritten('wrong-count', 'three `present` rows', 'four `present` rows'));
  check('5.4.1: a rewritten row count fails', wrongCount.code === 1, 'exit=' + wrongCount.code);
  check('5.4.1: it counts what the log has', /FAIL 5\.4\.1: 4 present rows: the capture has 3/.test(wrongCount.out), wrongCount.out);

  // --- 5.4's claims, held to the block it quotes ---------------------------
  const quietGuard = claims(rewritten('quiet-guard', '`true` for the dissect list', '`false` for the dissect list'));
  check('5.4: a rewritten guard verdict fails', quietGuard.code === 1, 'exit=' + quietGuard.code);
  check('5.4: it says what the guard reports', /FAIL 5\.4: the dissect guard reports false: reads true \/ true/.test(quietGuard.out), quietGuard.out);

  const wrongBlockCount = claims(rewritten('wrong-block-count', 'Three rows are `present`', 'Four rows are `present`'));
  check('5.4: a rewritten row count fails', wrongBlockCount.code === 1, 'exit=' + wrongBlockCount.code);
  check('5.4: it counts the block', /FAIL 5\.4: 4 present rows: the capture has 3/.test(wrongBlockCount.out), wrongBlockCount.out);

  // The block itself drifting from its reading note: the guard line changes, the prose does not.
  // A bullet no rule understands would otherwise be reported as fine by omission.
  const orphanBullet = claims(rewritten('orphan-bullet', '- `dialogs total=0`. The zero', '- Some reworded sentence with no claim in it.\n- `dialogs total=0`. The zero'));
  check('a bullet no rule understands fails', orphanBullet.code === 1, 'exit=' + orphanBullet.code);
  check('it says which bullet escaped', /FAIL 5\.4\.1: this bullet is checked by a rule: no rule matched: Some reworded sentence/.test(orphanBullet.out), orphanBullet.out);

  const driftedBlock = claims(rewritten('drifted-block', 'scanner guard -> true / true', 'scanner guard -> true / nil'));
  check('5.4: a block that no longer matches its note fails', driftedBlock.code === 1, 'exit=' + driftedBlock.code);
  check('5.4: it names the line that went missing', /FAIL 5\.4: its own block has scanner guard -> true \/ true: not there/.test(driftedBlock.out), driftedBlock.out);

  // --- 5.5's claims, held to the block it quotes (7.5 has no log file) -----
  check('5.5: both guards are read from its block', /ok {3}5\.5: the scanner guard asks for enumSectionsOfModule/.test(agreement.out), agreement.out);
  check('5.5: the registration call is read from its block', /ok {3}5\.5: the registration attempt returned nil/.test(agreement.out), agreement.out);
  check('5.5: every bullet is recognised', (agreement.out.match(/ok {3}5\.5: this bullet is checked by a rule/g) || []).length === 6, agreement.out);

  const wrongDialogs55 = claims(rewritten('wrong-dialogs-55', 'Two dialogs, at two different moments', 'Three dialogs, at three different moments'));
  check('5.5: a rewritten dialog count fails', wrongDialogs55.code === 1, 'exit=' + wrongDialogs55.code);
  check('5.5: it reads the tally', /FAIL 5\.5: the tally reads 3: reads dialogs total=2/.test(wrongDialogs55.out), wrongDialogs55.out);

  const wrongRegistration = claims(rewritten('wrong-registration', 'the registration attempt returned `nil`', 'the registration attempt returned `done`'));
  check('5.5: a rewritten registration result fails', wrongRegistration.code === 1, 'exit=' + wrongRegistration.code);
  check('5.5: it reads the call line', /FAIL 5\.5: the registration attempt returned done: reads call ok=true returned=nil/.test(wrongRegistration.out), wrongRegistration.out);

  const drifted55 = claims(rewritten('drifted-55', '\ndialogs total=2\n', '\ndialogs total=3\n'));
  check('5.5: a block that no longer matches its note fails', drifted55.code === 1, 'exit=' + drifted55.code);
  check('5.5: it names the tally that went missing', /FAIL 5\.5: the tally reads 2: reads dialogs total=3/.test(drifted55.out), drifted55.out);

  const advisoryGone = claims(rewritten('advisory-gone', 'note: DoNotAutoExpand is set best-effort by UEInfoStructureDissect.LUA', 'note: the property is set best-effort by UEInfoStructureDissect.LUA'));
  check('5.5: a block missing its advisory line fails', advisoryGone.code === 1, 'exit=' + advisoryGone.code);
  check('5.5: it says the advisory line is gone', /FAIL 5\.5: an advisory line mentions DoNotAutoExpand: no such line/.test(advisoryGone.out), advisoryGone.out);

  const orphan55 = claims(rewritten('orphan-55', '- `ce=7.51` is what', '- A reworded sentence with no claim in it.\n- `ce=7.51` is what'));
  check('5.5: a bullet no rule understands fails', orphan55.code === 1, 'exit=' + orphan55.code);
  check('5.5: it names the bullet that escaped', /FAIL 5\.5: this bullet is checked by a rule: no rule matched: A reworded sentence/.test(orphan55.out), orphan55.out);

  // --- the table itself, against all three sections -----------------------
  check('every rule is reported as used', (agreement.out.match(/ok {3}a bullet uses the rule for /g) || []).length === 17, agreement.out);
  check('a rule is named, with the count of bullets that matched it', /ok {3}a bullet uses the rule for 5\.4: both guards are quiet, each with its own verdict: 1 bullet/.test(agreement.out), agreement.out);

  // A rule can go stale from either side: the prose stops saying what the matcher reads.
  const staleRule = claims(rewritten('stale-rule', 'Both guards are quiet (`true` for the scanner list, `true` for the dissect list).', 'Both guards are quiet.'));
  check('a rule no bullet uses fails', staleRule.code === 1, 'exit=' + staleRule.code);
  check('it names the rule nothing uses', /FAIL a bullet uses the rule for 5\.4: both guards are quiet, each with its own verdict: no bullet under 5\.4, 5\.4\.1 or 5\.5 matches it/.test(staleRule.out), staleRule.out);

  // --- a literal's target is the citation, not the wording -----------------
  // A passing mention of 5.5 used to re-aim the literal at 5.5's block, which then passed.
  const bareMention = claims(rewritten('bare-mention', '`dialogs total=2` (5.5)', '5.5, `dialogs total=2`'));
  check('a bare mention of 5.5 does not move a literal', bareMention.code === 1, 'exit=' + bareMention.code);
  check('it looks for the literal in the section it is in', /FAIL 5\.4: its own block has dialogs total=2: not there/.test(bareMention.out), bareMention.out);

  // A citation has to name a capture the verifier can find, not just look like one.
  const unknownCitation = claims(rewritten('unknown-citation', '`dialogs total=2` (5.5)', '`dialogs total=2` (5.6)'));
  check('a citation naming an unknown capture fails', unknownCitation.code === 1, 'exit=' + unknownCitation.code);
  check('it says which citation it cannot resolve', /FAIL 5\.4: the citation names a capture the verifier knows: \(5\.6\) is neither 5\.4\.1 nor 5\.5/.test(unknownCitation.out), unknownCitation.out);

  // --- names are compared whole --------------------------------------------
  // 'enumSectionsOfModuleEx' used to satisfy the bullet's 'enumSectionsOfModule' by substring.
  const prefixName = claims(rewritten('prefix-name', 'scanner guard -> false / This Cheat Engine build is missing: enumSectionsOfModule. Update', 'scanner guard -> false / This Cheat Engine build is missing: enumSectionsOfModuleEx. Update'));
  check('a longer name does not satisfy a shorter one', prefixName.code === 1, 'exit=' + prefixName.code);
  check('it reports the names the guard really gives', /FAIL 5\.5: the scanner guard asks for enumSectionsOfModule: enumSectionsOfModuleEx/.test(prefixName.out), prefixName.out);

  // --- a fixture for each rule that had only passing evidence ---------------
  // Each rewrite stops one rule's claim from matching, so that rule is shown to be able to fail and
  // not only to pass, and the rewrite is narrow enough that nothing else breaks with it.
  function ruleFails(name, from, to, what, test) {
    const result = claims(rewritten(name, from, to));
    check(name + ': exit 1', result.code === 1, 'exit=' + result.code + '\n' + result.out);
    check(name + ': only that check fails', (result.out.match(/^FAIL /gm) || []).length === 1, 'failing lines: ' + (result.out.match(/^FAIL .*/gm) || []).join(' | '));
    check(name + ': ' + what, test.test(result.out), result.out);
  }

  ruleFails('no-row-rule', 'No `DoNotAutoExpand` row, and no guard line naming it.', 'No `NotAProperty` row, and no guard line naming it.', 'it reports the advisory line as missing', /FAIL 5\.4\.1: an advisory line mentions NotAProperty instead: no such line/);

  ruleFails('stays-rule', '`DoNotAutoExpand` stays `unknown`', '`DoNotAutoExpand` stays `present`', 'it reports the row as absent', /FAIL 5\.4: DoNotAutoExpand reads present: no such row/);

  ruleFails('global-and-listed-rule', '`getElementByOffsetExact` is `nil` as a global and still `present`', '`getElementByOffsetExact` is `nil` as a global and still `unknown`', 'it reports the status row as absent', /FAIL 5\.4: getElementByOffsetExact is unknown in the status list: no such row/);

  // Both of these put into 5.4's block a line its prose says is not there.
  ruleFails('no-tally-rule', 'write DoNotAutoExpand ok=true err=nil\ndone', 'write DoNotAutoExpand ok=true err=nil\ndialogs total=0\ndone', 'it finds the tally that should not be there', /FAIL 5\.4: the capture has no dialog tally: dialogs total=0/);

  ruleFails('no-dialog-rule', 'write DoNotAutoExpand ok=true err=nil\ndone', 'write DoNotAutoExpand ok=true err=nil\n[messageDialog] zz\t1\t2\ndone', 'it finds the dialog line that should not be there', /FAIL 5\.4: no messageDialog line appears: \[messageDialog\] zz/);

  // The refusal rule's six checks: the verdict, and each guard naming only its own caller's APIs.
  ruleFails('refusal-verdict', 'scanner guard -> false /', 'scanner guard -> true /', 'it reports that the guard does not refuse', /FAIL 5\.5: the scanner guard refuses: reads true \//);

  ruleFails('refusal-names', 'scanner guard -> false / This Cheat Engine build is missing: enumSectionsOfModule. Update', 'scanner guard -> false / This Cheat Engine build is missing: enumSectionsOfModule, registerStructureDissectOverride2. Update', "it reports that the scanner named another caller's API", /FAIL 5\.5: the scanner guard asks for nothing else: enumSectionsOfModule, registerStructureDissectOverride2/);

  ruleFails('stays-at-rule', '`dialogs after dissect load` stays at 1', '`dialogs after dissect load` stays at 3', 'it reports the count the line really has', /FAIL 5\.5: dialogs after dissect load stays at 3: reads dialogs after dissect load=1/);

  // 5.1 has a note that also says "the rows read three `MISSING`", so the anchor starts at the bullet.
  ruleFails('missing-rows-rule', 'The self-test rows read three `MISSING`', 'The self-test rows read two `MISSING`', 'it counts the MISSING rows', /FAIL 5\.5: 2 MISSING rows: the capture has 3/);

  ruleFails('version-rule', "the self-test's own `Cheat Engine: 7.5.0.7721` comes from", "the self-test's own `Cheat Engine: 7.5.0.7720` comes from", 'it reports the version actually printed', /FAIL 5\.5: the self-test prints 7\.5\.0\.7720: no \[print\] Cheat Engine: 7\.5\.0\.7720/);
  // --- one fixture per check ----------------------------------------------
  // Every row builds an input that falsifies the checks it names. The meta-check at the end fails on
  // any check that ran here and was never made to fail, so a check cannot quietly stop testing
  // anything: reading an undefined capture group is exactly that failure mode, and it passed forever.
  const mutDir = path.join(sandbox, 'mutations');
  function writeMut(name, text) {
    const p = path.join(mutDir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
    return p;
  }
  function probe(args) {
    const result = spawnSync(process.execPath, [VERIFIER, ...args], { encoding: 'utf8', env: { ...process.env, VERIFY_CAPTURE_JSON: '1' } });
    return recordNames({ code: result.status, out: (result.stdout || '') + (result.stderr || '') });
  }
  function expectFails(label, result, expects) {
    check(label + ': exit 1', result.code === 1, 'exit=' + result.code + '\n' + result.out);
    for (const want of expects) check(label + ': fails ' + want, result.failedNames.includes(want), result.out);
  }
  // A mutation of one fenced block only, so the rest of the doc cannot answer for it.
  function blockDoc(prefix, from, to) {
    const start = docText.indexOf('### ' + prefix);
    const open = docText.indexOf('```', start);
    const close = docText.indexOf('```', open + 3);
    return docText.slice(0, open + 3) + docText.slice(open + 3, close).replace(from, to) + docText.slice(close);
  }

  const logSource = fs.readFileSync(LOG, 'utf8');
  const logRows = [
    ['log: dialogs after scanner load', /dialogs after scanner load=0/, 'dialogs after scanner load=1', ['5.4.1: the log has dialogs after scanner load=0']],
    ['log: dissect load line', /dissect load ok=true err=nil/, 'dissect load ok=false err=nil', ['5.4.1: the log has dissect load ok=true err=nil']],
    ['log: dialogs after dissect load', /dialogs after dissect load=0/, 'dialogs after dissect load=1', ['5.4.1: the log has dialogs after dissect load=0']],
    ['log: no dissect registration', /dissect registration:\r?\n/, '', ['5.4.1: the capture has dissect registration']],
    ['log: call line reads false', /call ok=true returned=nil/, 'call ok=false returned=nil', ['5.4.1: the log has call ok=true returned=nil']],
    ['log: dialogs total=1', /dialogs total=0/, 'dialogs total=1', ['5.4.1: the log has dialogs total=0', '5.4: the committed log has dialogs total=0']],
    ['log: scanner guard refuses', /scanner guard -> true \/ nil/, 'scanner guard -> false / nil', ['5.4.1: the scanner guard reads true / nil']],
    ['log: dissect guard refuses', /dissect guard -> true \/ nil/, 'dissect guard -> false / nil', ['5.4.1: the dissect guard reads true / nil']],
    ['log: two present rows', /(\n\s+getElementByOffsetExact\s+)present/, '$1MISSING', ['5.4.1: 3 present rows']],
    ['log: ce=7.6', /^ce=7\.7$/m, 'ce=7.6', ['5.4.1: the log has ce=7.7']],
    ['log: Lua 5.4', /_VERSION=Lua 5\.3/, '_VERSION=Lua 5.4', ['5.4.1: the log has _VERSION=Lua 5.3']],
    ['log: createStructure failed', /createStructure ok=true/, 'createStructure ok=false', ['5.4.1: the log has createStructure ok=true']],
    ['log: addElement failed', /addElement ok=true/, 'addElement ok=false', ['5.4.1: the log has addElement ok=true']],
    ['log: write bogus name failed', /write bogus name ok=true/, 'write bogus name ok=false', ['5.4.1: the log has write bogus name ok=true']],

    ['log: a row for DoNotAutoExpand', /\[print\]   control: unknown names raise/, '[print]   DoNotAutoExpand               present\n[print]   control: unknown names raise', ['5.4.1: no self-test row for DoNotAutoExpand']],
    ['log: a guard naming DoNotAutoExpand', /scanner guard -> true \/ nil/, 'scanner guard -> true / DoNotAutoExpand', ['5.4.1: no guard line naming DoNotAutoExpand']],
    ['log: no advisory for it', /\[print\]   note: DoNotAutoExpand is set best-effort[^\n]*\n/, '', ['5.4.1: an advisory line mentions DoNotAutoExpand instead']],
    ['log: DoNotAutoExpand present', /(\n\s+DoNotAutoExpand\s+)unknown/, '$1present', ['5.4.1: 3 present rows']],
  ];
  for (const [label, from, to, expects] of logRows) {
    const capture = writeMut(label.replace(/[^a-z0-9]+/gi, '-') + '.txt', logSource.replace(from, to));
    expectFails(label, probe(['--capture', capture, '--sections-only', '--claims']), expects);
  }
  const notDone = writeMut('log-not-done.txt', logSource.replace(/\bdone\s*$/, ''));
  expectFails('log: not ending in done', probe(['--capture', notDone, '--sections-only']), ['the capture ends with done']);

  const docRows = [
    ['doc 5.4: two present rows', blockDoc('5.4 ', /(\n\s+getElementByOffsetExact\s+)present/, '$1MISSING'), ['5.4: 3 present rows', '5.4: getElementByOffsetExact is present in the status list']],
    ['doc 5.4: the global is a function', blockDoc('5.4 ', /(\n\s+getElementByOffsetExact\s+)nil/, '$1function'), ['5.4: getElementByOffsetExact is nil as a global']],
    ['doc 5.4: status not unknown', blockDoc('5.4 ', /(\n\s+DoNotAutoExpand\s+)unknown/, '$1present'), ['5.4: DoNotAutoExpand reads unknown']],
    ['doc 5.4: scanner guard refuses', blockDoc('5.4 ', /scanner guard -> true \/ true/, 'scanner guard -> false / true'), ['5.4: the scanner guard reports true', '5.4: its own block has scanner guard -> true / true']],
    ['doc 5.4: dissect guard refuses', blockDoc('5.4 ', /dissect guard -> true \/ true/, 'dissect guard -> false / true'), ['5.4: the dissect guard reports true']],
    ['doc 5.4: the control confirmed', blockDoc('5.4 ', /NOT CONFIRMED/, 'CONFIRMED'), ['5.4: the capture has NOT CONFIRMED']],
    ['doc 5.4: no type line', blockDoc('5.4 ', /type CheckUEAPIStatus=function:[^\n]*\n/, ''), ['5.4: its own block has type CheckUEAPIStatus=function:']],
    ['doc 5.5: tally is 3', blockDoc('5.5 ', /dialogs total=2/, 'dialogs total=3'), ['5.4: the 5.5 block has dialogs total=2', '5.5: the tally reads 2']],
    ['doc 5.5: one dialog line', blockDoc('5.5 ', /\[messageDialog\][^\n]*\n/, ''), ['5.5: 2 dialog lines']],
    ['doc 5.5: registration tally', blockDoc('5.5 ', /dialogs after registration attempt=2/, 'dialogs after registration attempt=3'), ['5.5: the registration attempt brings it to 2']],
    ['doc 5.5: dissect tally', blockDoc('5.5 ', /dialogs after dissect load=1/, 'dialogs after dissect load=0'), ['5.5: dialogs after dissect load stays at 1']],
    ['doc 5.5: two MISSING rows', blockDoc('5.5 ', /(\[print\]   enumSectionsOfModule\s+)MISSING/, '$1present'), ['5.5: 3 MISSING rows']],
    ['doc 5.5: the control confirmed', blockDoc('5.5 ', /NOT CONFIRMED/, 'CONFIRMED'), ['5.5: the capture has NOT CONFIRMED']],
    ['doc 5.5: write bogus name failed', blockDoc('5.5 ', /write bogus name ok=true/, 'write bogus name ok=false'), ['5.5: its own block has write bogus name ok=true']],
    ['doc 5.5: a row for DoNotAutoExpand', blockDoc('5.5 ', /\[print\]   control: unknown names raise/, '[print]   DoNotAutoExpand               MISSING\n[print]   control: unknown names raise'), ['5.5: no self-test row for DoNotAutoExpand']],
    ['doc 5.5: no advisory for it', blockDoc('5.5 ', /\[print\]   note: DoNotAutoExpand is set best-effort[^\n]*\n/, ''), ['5.5: an advisory line mentions DoNotAutoExpand']],
    ['doc 5.5: another version', blockDoc('5.5 ', /Cheat Engine: 7\.5\.0\.7721/, 'Cheat Engine: 7.5.0.7722'), ['5.5: the self-test prints 7.5.0.7721']],
    ['doc 5.5: ce=7.52', blockDoc('5.5 ', /ce=7\.51/, 'ce=7.52'), ['5.5: its own block has ce=7.51']],
    ['doc 5.5: no type line', blockDoc('5.5 ', /type CheckUEAPIStatus=function:[^\n]*\n/, ''), ['5.5: its own block has type CheckUEAPIStatus=']],
    ['doc 5.5: returned false', blockDoc('5.5 ', /call ok=true returned=nil/, 'call ok=true returned=false'), ['5.5: the registration attempt returned nil']],
    ['doc 5.5: the dissect guard names one API', blockDoc('5.5 ', /missing: registerStructureDissectOverride2, getElementByOffsetExact\. Update/, 'missing: registerStructureDissectOverride2. Update'), ['5.5: the dissect guard asks for registerStructureDissectOverride2 and getElementByOffsetExact']],
    ['doc 5.5: the scanner names another API', blockDoc('5.5 ', /scanner guard -> false \/ This Cheat Engine build is missing: enumSectionsOfModule\./, 'scanner guard -> false / This Cheat Engine build is missing: enumSectionsOfModuleEx.'), ['5.5: the scanner guard asks for enumSectionsOfModule']],
    ['doc 5.5: the scanner does not refuse', blockDoc('5.5 ', /scanner guard -> false \//, 'scanner guard -> true /'), ['5.5: the scanner guard refuses']],
    ['doc 5.5: the dissect guard does not refuse', blockDoc('5.5 ', /dissect guard -> false \//, 'dissect guard -> true /'), ['5.5: the dissect guard refuses']],
    ['doc 5.5: no scanner load line', blockDoc('5.5 ', /scanner load[^\n]*\n/g, ''), ['5.5: the capture has scanner load']],
    ['doc 5.5: the dissect guard names the other caller\'s API', blockDoc('5.5 ', /missing: registerStructureDissectOverride2, getElementByOffsetExact\./, 'missing: registerStructureDissectOverride2, getElementByOffsetExact, enumSectionsOfModule.'), ['5.5: the dissect guard asks for nothing else']],
    ['doc 5.5: the sentence disagrees with itself', docText.replace('Two dialogs, at two different moments', 'Two dialogs, at three different moments'), ['5.5: the dialogs and the moments in the sentence agree']],
    ['doc 5.5: a Measured heading over an unbacked block', docText.replace('### 5.5 Transcribed: Cheat Engine 7.5.0.7721', '### 5.5 Measured: Cheat Engine 7.5.0.7721'), ['5.5: a section headed Measured does not carry an unbacked block']],
    ['doc 5.4.1: a Measured heading over an unbacked block', docText.replace('### 5.4.1 Current list, run on the same build', '### 5.4.1 Measured\n\n**Unbacked:** this section is marked, wrongly.'), ['5.4.1: a section headed Measured does not carry an unbacked block']],
    ['doc 5.4.1: no log named and no marker', docText.replace('the log is `logs/7.7.0.10621-2026-12-02.log`, committed under the hashes in `tests/autorun/script-hashes.txt`', 'the capture it quotes is committed under the hashes in `tests/autorun/script-hashes.txt`'), ['5.4.1: a section with no committed log is marked unbacked']],
    ['doc: a 5.4 bullet no rule reads', docText.replace(/- Both guards are quiet[^\n]*/, '- Nothing here is a shape any rule reads.'), ['5.4: this bullet is checked by a rule']],
    ['doc: a 5.4.1 bullet no rule reads', docText.replace('No `DoNotAutoExpand` row, and no guard line naming it.', 'Nothing here is a shape any rule reads.'), ['5.4.1: this bullet is checked by a rule']],
    ['doc: a 5.5 bullet no rule reads', docText.replace(/Both guards refuse on this build and name only what their caller needs:[^\n]*/, 'Nothing here is a shape any rule reads.'), ['5.5: this bullet is checked by a rule']],
    ['doc: no bullets at all', docText.replace(/^- .*$/gm, ''), [
      'a bullet uses the rule for 5.4.1: a member dropped from the list leaves no row, only a note',
      'a bullet uses the rule for 5.4.1: both guard lines end in the same value',
      'a bullet uses the rule for 5.4: both guards are quiet, each with its own verdict',
      'a bullet uses the rule for 5.4: a count of rows that are `present`',
      'a bullet uses the rule for 5.4.1: a count written "three `present` rows"',
      'a bullet uses the rule for 5.4: a status row stays the value the prose gives it',
      'a bullet uses the rule for 5.4: one name, a global value and a listed value',
      'a bullet uses the rule for 5.4: no dialog tally, because that capture predates it',
      'a bullet uses the rule for 5.4: no messageDialog line at all',
      "a bullet uses the rule for 5.5: both guards refuse, each naming only its caller's APIs",
      'a bullet uses the rule for 5.5: the dialog count, the tally and the moments agree',
      'a bullet uses the rule for 5.5: a count line stays at a number',
      'a bullet uses the rule for 5.5: a count of MISSING rows',
      'a bullet uses the rule for 5.5: the advisory line is there and no row is',
      'a bullet uses the rule for 5.5: the version the self-test printed',
      'a bullet uses the rule for 5.5: the registration attempt returned a value',
      'a bullet uses the rule for a quoted literal is in the capture it cites, or in its own section\'s',
    ]],
    ['doc: neither 5.4 nor 5.5 is a section', docText.replace(/### 5\.4 Transcribed/, '### 5.4x Transcribed').replace(/### 5\.5 Transcribed/, '### 5.5x Transcribed'), ['PREFLIGHT_VERIFY.md 5.4 and 5.5 quote the capture sections']],
  ];
  for (const [label, mutated, expects] of docRows) {
    const doc = writeMut(label.replace(/[^a-z0-9]+/gi, '-') + '.md', mutated);
    expectFails(label, probe(['--capture', LOG, '--sections-only', '--claims', '--doc', doc]), expects);
  }

  // One bullet, two sides: the prose renames the member it says has no row, and the log supplies the
  // row and the guard line that must not be there. Either side alone leaves both claims passing.
  const notAPropertyDoc = writeMut('not-a-property.md', docText.replace('No `DoNotAutoExpand` row, and no guard line naming it.', 'No `NotAProperty` row, and no guard line naming it.'));
  const notAPropertyLog = writeMut('not-a-property.txt', logSource
    .replace(/\[print\]   control: unknown names raise/, '[print]   NotAProperty                   present\n[print]   control: unknown names raise')
    .replace(/scanner guard -> true \/ nil/, 'scanner guard -> true / nil NotAProperty'));
  expectFails('log+doc: a row and a guard for the member that should have neither', probe(['--capture', notAPropertyLog, '--sections-only', '--claims', '--doc', notAPropertyDoc]), [
    '5.4.1: no self-test row for NotAProperty',
    '5.4.1: no guard line naming NotAProperty',
  ]);

  // The hash file is judged against the files it names, so a wrong hash has to be reported per file.
  const wrongHashes = recordedHashes().map((e) => 'ff' + e.hash.slice(2) + '  ' + e.name).join('\n');
  const wrongHashesFile = writeMut('wrong-hashes.txt', wrongHashes + '\n');
  expectFails('hashes: every entry wrong', probe(['--capture', LOG, '--sections-only', '--hashes', wrongHashesFile]), [
    'hash matches the file: UEInfoScanner.LUA',
    'hash matches the file: UEAPIPreflightSelfTest.LUA',
    'hash matches the file: UEInfoStructureDissect.LUA',
    'hash matches the file: tests/autorun/preflight_driver.lua',
    'every hash matches the file it names',
  ]);
  const noDriverHashes = recordedHashes().filter((e) => !e.name.endsWith('preflight_driver.lua')).map((e) => e.hash + '  ' + e.name).join('\n');
  expectFails('hashes: no driver entry', probe(['--capture', LOG, '--sections-only', '--hashes', writeMut('no-driver-hashes.txt', noDriverHashes + '\n')]), ['script-hashes.txt covers the driver']);

  // The failure the archived capture really produces: full mode with no record beside it.
  expectFails('full mode: no run record beside the capture', probe(['--capture', LOG]), ['the run record beside the capture exists']);

  // The hash file's own failure branches: unreadable, unparseable, empty.
  expectFails('hashes: no such file', probe(['--capture', LOG, '--sections-only', '--hashes', path.join(sandbox, 'no-such-hashes.txt')]), ['script-hashes.txt is readable']);
  expectFails('hashes: a line that is not a hash', probe(['--capture', LOG, '--sections-only', '--hashes', writeMut('junk-hashes.txt', 'not a hash line\n')]), ['script-hashes.txt lines are <sha256>  <name>']);
  expectFails('hashes: an empty file', probe(['--capture', LOG, '--sections-only', '--hashes', writeMut('empty-hashes.txt', '')]), ['script-hashes.txt lists hashes']);

  // And the record's own claims, which only the strict pass reads.
  expectFails('record: no script hashes line', verify(buildFixture(path.join(sandbox, 'no-script-hashes'), { noScriptHashes: true })), ['the run record carries the script hashes']);
  expectFails('record: no driver entry', verify(buildFixture(path.join(sandbox, 'no-driver-entry'), { dropDriver: true })), ['the run recorded a driver hash']);
  expectFails('record: no capture line', verify(buildFixture(path.join(sandbox, 'no-capture-line'), { noCapture: true })), ['the run record names this capture']);

  // The inventory only knows what ran, so a check no run reaches is invisible to it. The verifier
  // reports the line each check is written on, so this compares those against the lines its own
  // source has calls on. Nothing is inferred from names: a dead check whose name shares a shape with
  // a live one matched it, and a fragment like ' present' turns up in names about dialogs.
  // Comments mention check(), so they are blanked out first; newlines are kept, so line numbers hold.
  function withoutComments(source) {
    let out = '';
    let quote = null;
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        out += c;
        if (c === '\\') { out += source[++i]; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; out += c; continue; }
      if (c === '/' && source[i + 1] === '/') {
        while (i < source.length && source[i] !== '\n') { out += ' '; i++; }
        out += '\n';
        continue;
      }
      if (c === '/' && source[i + 1] === '*') {
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) { out += source[i] === '\n' ? '\n' : ' '; i++; }
        out += '  ';
        i++;
        continue;
      }
      out += c;
    }
    return out;
  }
  const written = [];
  withoutComments(fs.readFileSync(VERIFIER, 'utf8'))
    .split('\n')
    .forEach((text, i) => {
      // The definitions declare the names; every other line with a call has to be reached.
      if (/\b(check|fail|pass)\(/.test(text) && !/\bfunction\s+(check|fail|pass)\(/.test(text)) written.push(i + 1);
    });
  const unreached = written.filter((line) => !reachedSites.has(line));
  check('every check written in the verifier is reached by a run', unreached.length === 0, unreached.length ? unreached.length + ' never reached: line ' + unreached.join(', line ') : written.length + ' call sites');

  const neverFailed = [...known].filter((n) => !madeToFail.has(n)).sort();
  check('every check that ran has a fixture that makes it fail', neverFailed.length === 0, neverFailed.length ? neverFailed.length + ' never failed: ' + neverFailed.join(' | ') : known.size + ' checks');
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
