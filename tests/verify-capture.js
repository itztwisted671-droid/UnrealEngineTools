#!/usr/bin/env node
// Judges a pre-flight capture by check instead of by reading it:
//   * every section that PREFLIGHT_VERIFY.md 5.4 and 5.5 record is present in the capture;
//   * the capture ends with done, so a truncated log cannot look like a pass;
//   * script-hashes.txt still matches the files it names;
//   * the run record beside the capture carries those same hashes, which is what ties the
//     capture - driver included - to the scripts the file describes.
// With --claims it also holds the bullets under 5.4, 5.4.1 and 5.5 to the capture each quotes, and
// fails a claim rule that no bullet in them uses. --evidence (which needs --claims) says the capture
// being judged is the log 5.4.1 quotes, so the file that section names is checked against it rather
// than assumed.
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

// Every name and call site this run judged, for the fixture suite: it needs the names without the
// detail, has to know a check can fail and not only that one passed, and has to know which written
// call sites were reached at all.
const judged = { passed: [], failed: [], sites: [] };

// The line in this file the check is written on: the third frame here is the caller's call, because
// the first is this function and the second is pass/fail/check. Counting beats matching names, which
// cannot tell a dead check from a live one whose name happens to share its shape.
function siteLine() {
  const here = String(new Error().stack)
    .split('\n')
    .map((frame) => frame.match(/verify-capture\.js:(\d+):\d+/))
    .filter(Boolean);
  return here.length > 2 ? Number(here[2][1]) : 0;
}

function pass(name, detail, site) {
  passed++;
  judged.passed.push(name);
  judged.sites.push(siteLine());
  if (site) judged.sites.push(site);
  console.log('ok   ' + name + (detail ? ': ' + detail : ''));
}

function fail(name, detail, site) {
  failed++;
  judged.failed.push(name);
  judged.sites.push(siteLine());
  if (site) judged.sites.push(site);
  console.log('FAIL ' + name + (detail ? ': ' + detail : ''));
}

function check(name, good, detail) {
  const site = siteLine();
  if (good) pass(name, detail, site);
  else fail(name, detail, site);
}

function usage() {
  console.log('usage: node tests/verify-capture.js --capture <file> [--run <run.txt>] [--sections-only]');
  console.log('       --capture       the run-capture-*.txt to judge');
  console.log('       --run           the run.txt it belongs to (default: run.txt beside the capture)');
  console.log('       --sections-only judge the sections and the hash file, not the capture\'s provenance');
  console.log('       --claims        hold the bullets under 5.4, 5.4.1 and 5.5 to the captures they quote, and');
  console.log('                       fail a claim rule that no bullet uses');
  console.log('       --evidence      with --claims: the capture is the log 5.4.1 quotes, so a different');
  console.log('                       file has to fail');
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

// The markers a capture must contain, in the order a run prints them. Pinned here rather than read out
// of PREFLIGHT_VERIFY.md: deriving them from the doc's own blocks meant that dropping a line from both
// the block and the capture shrank what a capture had to contain, and the check still passed. A new
// line the driver emits is a deliberate edit to this list, which is the point of having it.
const REQUIRED_MARKERS = [
  'ce=', '_VERSION=',
  'scanner load ok=', 'type CheckUEAPIStatus=', 'dialogs after scanner load=',
  'raw globals:', 'statuses:', 'scanner guard ->',
  'dissect load ok=', 'dialogs after dissect load=', 'dissect registration:', 'dissect guard ->',
  'self-test:', 'self-test ok=', 'dialogs total=',
  'element write control:', 'done',
];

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

// The bullets under one section, with the '- ' removed: each says what a capture shows.
function claimBullets(text, headingTest) {
  const bullets = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      inSection = headingTest.test(heading[1].trim());
      continue;
    }
    if (inSection && /^-\s+/.test(line)) bullets.push(line.replace(/^-\s+/, ''));
  }
  return bullets;
}

// The lines under a heading that starts with `prefix`, up to the next heading: prose and fenced
// blocks alike, since a section can name its capture outside a block.
function sectionLines(text, prefix) {
  const lines = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      inSection = heading[1].trim().startsWith(prefix);
      continue;
    }
    if (inSection) lines.push(line);
  }
  return lines;
}

// The heading text of the section a prefix names, or '' when the doc has no such section.
function sectionHeading(text, prefix) {
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading && heading[1].trim().startsWith(prefix)) return heading[1].trim();
  }
  return '';
}

// The capture a section says it quotes: the first `...log` it names in backticks.
function namedLog(text, prefix) {
  const named = sectionLines(text, prefix).join('\n').match(/`([^`]*\.log)`/);
  return named ? named[1] : null;
}

// A section backed by a committed log must not claim otherwise, and a section with no committed log
// has to say so: otherwise a transcription of a console passes for a measured capture, or a log the
// repo holds goes uncited. Whether a section is backed is a fact about the file it names, not about
// its wording, so the answer comes from the repo rather than from the prose.
const UNBACKED = '**Unbacked:**';
const CLAIM_SECTIONS = [['5.4', '5.4 '], ['5.4.1', '5.4.1 '], ['5.5', '5.5 ']];

function checkUnbacked(text) {
  for (const [label, prefix] of CLAIM_SECTIONS) {
    const marked = sectionLines(text, prefix).some((line) => line.startsWith(UNBACKED));
    const named = namedLog(text, prefix);
    const backed = named !== null && fs.existsSync(path.join(REPO, named));
    if (backed) {
      check(label + ': a section with a committed log is not marked unbacked', !marked, marked ? 'marked, but ' + named + ' is in the repo' : '');
    } else {
      const why = named === null ? 'names no log and carries no ' + UNBACKED + ' line' : 'names ' + named + ', which is not in the repo, and carries no ' + UNBACKED + ' line';
      check(label + ': a section with no committed log is marked unbacked', marked, marked ? '' : why);
    }
  }
}

// A heading saying "Measured" promises a capture; a block marked unbacked says there is none. Both
// at once is two signals about one block, so whichever wording is right, the section is refused. The
// marker rule above decides whether the block is marked; this only refuses the disagreement.
const MEASURED = /\bmeasured\b/i;

function checkMeasuredHeadings(text) {
  for (const [label, prefix] of CLAIM_SECTIONS) {
    const heading = sectionHeading(text, prefix);
    const marked = sectionLines(text, prefix).some((line) => line.startsWith(UNBACKED));
    const disagrees = marked && MEASURED.test(heading);
    check(label + ': a section headed Measured does not carry an unbacked block', !disagrees, disagrees ? 'heading "' + heading + '" above a block marked ' + UNBACKED : '');
  }
}

// The same claim one line higher: prose that points at a section as the place a result was measured
// promises that section's capture just as a heading does. Citing an unbacked section is refused for
// the same reason, so the sentence and the block cannot tell different stories about one block.
// A reference counts in parentheses - "(5.4)" - or after a word that turns the number into a pointer
// - "in 5.4", "see 5.5". A bare number in ordinary prose, as in "every section 5.4 and 5.5 record",
// says nothing about where a result came from, and the rule text describing this check would be the
// first thing such a test failed.
const CITATION = /\((5\.(?:4\.1|4|5))\)|\b(?:in|under|from|per|see|at|by)\s+(5\.(?:4\.1|4|5))\b/gi;

function checkMeasuredCitations(text) {
  const unbacked = CLAIM_SECTIONS.filter(([, prefix]) => sectionLines(text, prefix).some((line) => line.startsWith(UNBACKED))).map(([label]) => label);
  const offenders = [];
  let inFence = false;
  let paragraph = null;
  // Prose wraps wherever the window is narrow, so a claim is judged as the paragraph it is: "measured
  // on 7.5" ending a line and "in 5.5" starting the next is still one sentence. Headings and bullets
  // stand alone, and a fenced capture is not prose at all. What the message names is the line the
  // citation itself sits on, not the paragraph's first: a long paragraph can begin several lines
  // above the sentence that cites the section.
  const flush = () => {
    if (!paragraph) return;
    const parts = [];
    let offset = 0;
    for (const part of paragraph.parts) {
      parts.push({ text: part.text, line: part.line, start: offset });
      offset += part.text.length + 1;
    }
    const prose = parts.map((part) => part.text).join(' ');
    if (MEASURED.test(prose)) {
      for (const hit of prose.matchAll(CITATION)) {
        const label = hit[1] || hit[2];
        if (!unbacked.includes(label)) continue;
        const part = parts.filter((candidate) => candidate.start <= hit.index).pop();
        offenders.push('line ' + (part ? part.line : paragraph.line) + ' calls ' + label + ' measured, but that block is ' + UNBACKED);
      }
    }
    paragraph = null;
  };
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      flush();
      inFence = !inFence;
      return;
    }
    if (inFence || trimmed === '' || /^#{1,6}\s/.test(trimmed) || /^([-*+]|\d+[.)])\s/.test(trimmed)) {
      flush();
      return;
    }
    if (!paragraph) paragraph = { line: index + 1, parts: [] };
    paragraph.parts.push({ text: trimmed, line: index + 1 });
  });
  flush();
  const detail = offenders.slice(0, 5).join(' | ') + (offenders.length > 5 ? ' (and ' + (offenders.length - 5) + ' more)' : '');
  check('no prose calls an unbacked section measured', offenders.length === 0, detail);
}

// The lines of the first fenced block under a heading that starts with `prefix`.
function fencedBlock(text, prefix) {
  const block = [];
  let inSection = false;
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      inSection = heading[1].trim().startsWith(prefix);
      inFence = false;
      continue;
    }
    if (!inSection) continue;
    if (/^```/.test(line.trim())) {
      if (inFence) break;
      inFence = true;
      continue;
    }
    if (inFence) block.push(line.replace(/\s+$/, ''));
  }
  return block;
}

// --- the claim rules ------------------------------------------------------
//
// Every bullet under 5.4, 5.4.1 and 5.5 is prose about a capture, so each sentence shape such a
// bullet can take is one entry below: `match` pulls that bullet's names and numbers out of it (null
// when the bullet is not this shape) and `run` holds them to the capture the bullet quotes, printing
// one `check` line per claim. Every entry is tried for every bullet, so a bullet that quotes several
// things is checked for each of them, and a bullet no entry recognises fails - which is what stops a
// reworded bullet from escaping. Each entry names itself and has to be used by a bullet somewhere in
// the doc, so a matcher the prose has moved away from cannot sit here untested.

const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const isRow = (line) => /^\[print\]\s+\S+\s+(present|MISSING|unknown)$/.test(line);
const isGuard = (line) => /^(scanner|dissect) guard ->/.test(line);
const hasRow = (lines, name, value) => lines.some((line) => new RegExp('^\\s+' + name + '\\s+' + value + '$').test(line));
const presentRows = (lines) => lines.filter((line) => /^\s+\S+\s+present$/.test(line)).length;

function guardTail(lines, which) {
  const line = lines.find((l) => l.startsWith(which + ' guard -> '));
  return line === undefined ? null : line.slice((which + ' guard -> ').length);
}

// A count rule only speaks for a bullet whose number is spelled out ('two', 'three').
function numbered(bullet, pattern) {
  const found = bullet.match(pattern);
  return found && NUMBERS[found[1].toLowerCase()] ? found : null;
}

// 'three rows are `present`' and 'three `present` rows' say the same thing.
function presentCountRule(sentence, { label, own, check }) {
  const want = NUMBERS[sentence[1].toLowerCase()];
  const got = presentRows(own);
  check(label + ': ' + want + ' present rows', got === want, got === want ? '' : 'the capture has ' + got);
}

const CLAIM_RULES = [
  {
    name: '5.4.1: a member dropped from the list leaves no row, only a note',
    match: (bullet) => bullet.match(/No `([A-Za-z0-9_]+)` row, and no guard line naming it/i),
    run: ([, name], { label, own, check }) => {
      const rows = own.filter((line) => isRow(line) && line.includes(name));
      const guards = own.filter((line) => isGuard(line) && line.includes(name));
      const advice = own.filter((line) => /^\[print\]/.test(line) && !isRow(line) && line.includes(name));
      check(label + ': no self-test row for ' + name, rows.length === 0, rows.join(' | '));
      check(label + ': no guard line naming ' + name, guards.length === 0, guards.join(' | '));
      check(label + ': an advisory line mentions ' + name + ' instead', advice.length > 0, advice.length > 0 ? '' : 'no such line');
    },
  },
  {
    name: '5.4.1: both guard lines end in the same value',
    match: (bullet) => bullet.match(/Both guard lines read `([^`]+)`/i),
    run: ([, want], { label, own, check }) => {
      const scanner = guardTail(own, 'scanner');
      const dissect = guardTail(own, 'dissect');
      check(label + ': the scanner guard reads ' + want, scanner !== null && scanner === want, scanner === null ? 'no scanner guard line' : 'reads ' + scanner);
      check(label + ': the dissect guard reads ' + want, dissect !== null && dissect === want, dissect === null ? 'no dissect guard line' : 'reads ' + dissect);
    },
  },
  {
    name: '5.4: both guards are quiet, each with its own verdict',
    match: (bullet) => bullet.match(/Both guards are quiet \(`([^`]+)` for the scanner list, `([^`]+)` for the dissect list\)/i),
    run: ([, scannerWants, dissectWants], { label, own, check }) => {
      const verdict = (tail) => (tail === null ? null : tail.split(' / ')[0]);
      const scanner = guardTail(own, 'scanner');
      const dissect = guardTail(own, 'dissect');
      check(label + ': the scanner guard reports ' + scannerWants, verdict(scanner) === scannerWants, scanner === null ? 'no scanner guard line' : 'reads ' + scanner);
      check(label + ': the dissect guard reports ' + dissectWants, verdict(dissect) === dissectWants, dissect === null ? 'no dissect guard line' : 'reads ' + dissect);
    },
  },
  {
    name: '5.4: a count of rows that are `present`',
    match: (bullet) => numbered(bullet, /(\w+) rows are `present`/i),
    run: presentCountRule,
  },
  {
    name: '5.4.1: a count written "three `present` rows"',
    match: (bullet) => numbered(bullet, /(\w+) `present` rows/i),
    run: presentCountRule,
  },
  {
    name: '5.4: a status row stays the value the prose gives it',
    match: (bullet) => bullet.match(/`(\w+)` stays `(\w+)`/),
    run: ([, name, value], { label, own, check }) => {
      const good = hasRow(own, name, value);
      check(label + ': ' + name + ' reads ' + value, good, good ? '' : 'no such row');
    },
  },
  {
    name: '5.4: one name, a global value and a listed value',
    match: (bullet) => bullet.match(/`(\w+)` is `(\w+)` as a global and still `(\w+)`/),
    run: ([, name, asGlobal, inList], { label, own, check }) => {
      const asGlobalRow = hasRow(own, name, asGlobal);
      const asListed = hasRow(own, name, inList);
      check(label + ': ' + name + ' is ' + asGlobal + ' as a global', asGlobalRow, asGlobalRow ? '' : 'no such row');
      check(label + ': ' + name + ' is ' + inList + ' in the status list', asListed, asListed ? '' : 'no such row');
    },
  },
  {
    name: '5.4: no dialog tally, because that capture predates it',
    match: (bullet) => bullet.match(/has no dialog tally/i),
    run: (_, { label, own, check }) => {
      const got = own.filter((line) => /^dialogs total=/.test(line));
      check(label + ': the capture has no dialog tally', got.length === 0, got.join(' | '));
    },
  },
  {
    name: '5.4: no messageDialog line at all',
    match: (bullet) => bullet.match(/absence of any `\[messageDialog\]` line/i),
    run: (_, { label, own, check }) => {
      const got = own.filter((line) => /^\[messageDialog\]/.test(line));
      check(label + ': no messageDialog line appears', got.length === 0, got.join(' | '));
    },
  },
  {
    name: "5.5: both guards refuse, each naming only its caller's APIs",
    match: (bullet) => bullet.match(/Both guards refuse on this build and name only what their caller needs: the scanner asks for `([^`]+)`, the dissect guard for `([^`]+)` and `([^`]+)`/i),
    run: ([, only, first, second], { label, own, check }) => {
      const verdictOf = (line) => (line === null ? null : line.split(' / ')[0]);
      // A guard names its APIs as the comma-separated list in the sentence it returns, so each name is
      // compared whole: 'enumSectionsOfModule' is not named just because 'enumSectionsOfModuleEx' is.
      const namedBy = (line) => {
        if (line === null) return [];
        const listed = line.split(' / ').slice(1).join(' / ').match(/missing: (.+?)\.\s/);
        return listed ? listed[1].split(',').map((name) => name.trim()).filter(Boolean) : [];
      };
      const named = (names) => (names.length ? names.join(', ') : 'names nothing');
      const scanner = guardTail(own, 'scanner');
      const dissect = guardTail(own, 'dissect');
      const scannerNames = namedBy(scanner);
      const dissectNames = namedBy(dissect);
      check(label + ': the scanner guard refuses', verdictOf(scanner) === 'false', scanner === null ? 'no scanner guard line' : 'reads ' + scanner);
      check(label + ': the scanner guard asks for ' + only, scannerNames.includes(only), named(scannerNames));
      check(label + ': the scanner guard asks for nothing else', !scannerNames.includes(first) && !scannerNames.includes(second), named(scannerNames));
      check(label + ': the dissect guard refuses', verdictOf(dissect) === 'false', dissect === null ? 'no dissect guard line' : 'reads ' + dissect);
      check(label + ': the dissect guard asks for ' + first + ' and ' + second, dissectNames.includes(first) && dissectNames.includes(second), named(dissectNames));
      check(label + ': the dissect guard asks for nothing else', !dissectNames.includes(only), named(dissectNames));
    },
  },
  {
    name: '5.5: the dialog count, the tally and the moments agree',
    match: (bullet) => {
      const found = bullet.match(/(\w+) dialogs, at (\w+) different moments/i);
      return found && NUMBERS[found[1].toLowerCase()] && NUMBERS[found[2].toLowerCase()] ? found : null;
    },
    run: ([, dialogsWanted, momentsWanted], { label, own, check }) => {
      const want = NUMBERS[dialogsWanted.toLowerCase()];
      const atMoments = NUMBERS[momentsWanted.toLowerCase()];
      // The name cannot carry both numbers: its failing case is a sentence whose two numbers differ,
      // and a name built from them would then be a different name every time, so nothing could ever
      // assert that this check fails.
      check(label + ': the dialogs and the moments in the sentence agree', want === atMoments, want + ' dialogs, ' + atMoments + ' moments');
      const tally = own.find((line) => /^dialogs total=\d+$/.test(line));
      const total = tally === undefined ? null : Number(tally.split('=')[1]);
      check(label + ': the tally reads ' + want, total === want, tally === undefined ? 'no dialogs total= line' : 'reads ' + tally);
      const raised = own.filter((line) => /^\[messageDialog\]/.test(line)).length;
      check(label + ': ' + atMoments + ' dialog lines', raised === atMoments, raised === atMoments ? '' : 'the capture has ' + raised);
      const atRegistration = own.find((line) => /^\s+dialogs after registration attempt=\d+$/.test(line));
      const registrationTotal = atRegistration === undefined ? null : Number(atRegistration.split('=')[1]);
      check(label + ': the registration attempt brings it to ' + atMoments, registrationTotal === atMoments, registrationTotal === atMoments ? '' : atRegistration === undefined ? 'no registration tally' : 'reads ' + atRegistration.trim());
    },
  },
  {
    name: '5.5: a count line stays at a number',
    match: (bullet) => bullet.match(/`([^`]+)` stays at (\d+)/),
    run: ([, which, at], { label, own, check }) => {
      const want = Number(at);
      const line = own.find((l) => l.startsWith(which + '='));
      const got = line === undefined ? null : Number(line.slice(which.length + 1));
      check(label + ': ' + which + ' stays at ' + want, got === want, got === want ? '' : line === undefined ? 'no such line' : 'reads ' + line);
    },
  },
  {
    name: '5.5: a count of MISSING rows',
    match: (bullet) => numbered(bullet, /read (\w+) `MISSING`/i),
    run: (sentence, { label, own, check }) => {
      const want = NUMBERS[sentence[1].toLowerCase()];
      const got = own.filter((line) => /^\[print\]\s+\S+\s+MISSING$/.test(line)).length;
      check(label + ': ' + want + ' MISSING rows', got === want, got === want ? '' : 'the capture has ' + got);
    },
  },
  {
    name: '5.5: the advisory line is there and no row is',
    match: (bullet) => bullet.match(/The `([A-Za-z0-9_]+)` advisory line is there and no row is/i),
    run: ([, name], { label, own, check }) => {
      const rows = own.filter((line) => isRow(line) && line.includes(name));
      const advice = own.filter((line) => /^\[print\]/.test(line) && !isRow(line) && line.includes(name));
      check(label + ': no self-test row for ' + name, rows.length === 0, rows.join(' | '));
      check(label + ': an advisory line mentions ' + name, advice.length > 0, advice.length > 0 ? '' : 'no such line');
    },
  },
  {
    name: '5.5: the version the self-test printed',
    match: (bullet) => bullet.match(/`Cheat Engine: ([\d.]+)`/),
    run: ([, version], { label, own, check }) => {
      const printed = '[print] Cheat Engine: ' + version;
      const found = own.some((line) => line.trim() === printed);
      check(label + ': the self-test prints ' + version, found, found ? '' : 'no ' + printed);
    },
  },
  {
    name: '5.5: the registration attempt returned a value',
    match: (bullet) => bullet.match(/the registration attempt returned `([^`]+)`/i),
    run: ([, want], { label, own, check }) => {
      const line = own.find((l) => /^\s+call ok=\w+ returned=/.test(l));
      const got = line === undefined ? null : line.trim().split('returned=')[1].split(' / ')[0];
      check(label + ': the registration attempt returned ' + want, got === want, line === undefined ? 'no registration call line' : 'reads ' + line.trim());
    },
  },
  {
    name: 'a quoted literal is in the capture it cites, or in its own section\'s',
    // A literal quoted as a capture line is looked for in the capture its section describes, unless
    // it cites another one: `dialogs total=2` (5.5) has to be in 5.5's block. The citation is the
    // only thing that moves the target, so a quote of another run says which run it is, and a
    // sentence that merely mentions one cannot re-aim it. This is also the broad rule, so it reports
    // how many literals it checked: a bullet of nothing but plain words must stay unrecognised
    // rather than be waved through by the backticks it does not have.
    match: (bullet) => bullet.match(/`[^`]+`/),
    run: (_, { bullet, label, own, check, targetOf }) => {
      let checked = 0;
      for (const [, literal, cited] of bullet.matchAll(/`([^`]+)`(?: \(([\d.]+)\))?/g)) {
        const target = targetOf(cited);
        if (!target) {
          checked++;
          check(label + ': the citation names a capture the verifier knows', false, '(' + cited + ') is neither 5.4.1 nor 5.5');
          continue;
        }
        if (literal.includes('=') || literal.includes(' -> ')) {
          checked++;
          const found = target.lines.some((line) => line.includes(literal));
          check(label + ': ' + target.name + ' has ' + literal, found, found ? '' : 'not there');
        } else if (/^\S+ \S+$/.test(literal)) {
          checked++;
          // A two-word literal is a member row ('DoNotAutoExpand unknown'), a section label
          // ('dissect registration') or a value quoted from one ('NOT CONFIRMED').
          const [namePart, valuePart] = literal.split(' ');
          const asSection = own.some((line) => line.trim() === literal + ':');
          const asRow = hasRow(own, namePart, valuePart);
          const found = asSection || asRow || own.some((line) => line.includes(literal));
          check(label + ': the capture has ' + literal, found, found ? '' : 'not there');
        }
      }
      return checked;
    },
  },
];

// Every entry above has to be exercised by a bullet somewhere in the doc: one that no bullet matches is
// either a sentence shape the prose stopped using or a matcher that stopped reading it, and either way
// it would sit in the table untested. The three sections are judged together, because a rule belongs to
// whichever section states the claim it reads.
function checkRulesUsed(bullets) {
  for (const rule of CLAIM_RULES) {
    const used = bullets.filter((bullet) => rule.match(bullet)).length;
    check('a bullet uses the rule for ' + rule.name, used > 0, used > 0 ? used + (used === 1 ? ' bullet' : ' bullets') : 'no bullet under 5.4, 5.4.1 or 5.5 matches it');
  }
}

// Holds a section's prose to the capture it quotes, so a rewrite of either side has to agree with
// the other. A literal is checked against the capture its section describes, unless it cites another
// one - `dialogs total=2` (5.5) - in which case that capture is the one it has to be in. Negatives
// ('this capture has no dialog tally') always describe the section's own block.
// A self-test row is a member listing ('[print]   name   present'); the advisory note that mentions
// a name is not a row, which is the distinction 5.4.1's first bullet draws.
function checkClaims(options) {
  const { label, bullets, own, log, blocks, ownName = 'its own block' } = options;
  if (!bullets.length) {
    fail(label + ': has bullets to check', 'no bullets found under ' + label);
    return;
  }
  // The capture a literal is checked against: the section's own, or the one it cites in parentheses
  // right after it. Nothing is read out of the sentence's wording, so a passing mention of 5.5 cannot
  // move where a literal is looked for; a citation naming an unknown capture is reported, not ignored.
  const targetOf = (cited) => {
    if (cited === undefined) return { lines: own, name: ownName };
    if (cited === '5.5') return { lines: blocks['5.5'] || [], name: 'the 5.5 block' };
    if (cited === '5.4.1') return { lines: log, name: 'the committed log' };
    return null;
  };

  for (const bullet of bullets) {
    const context = { bullet, label, own, check, targetOf };
    let matched = 0;
    for (const rule of CLAIM_RULES) {
      const found = rule.match(bullet);
      if (!found) continue;
      // A rule returns how many claims it checked when it can check more than one.
      const checked = rule.run(found, context);
      matched += typeof checked === 'number' ? checked : 1;
    }
    check(label + ': this bullet is checked by a rule', matched > 0, matched > 0 ? '' : 'no rule matched: ' + bullet.slice(0, 120));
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

// The doc hash a record carries: '<sha256>  PREFLIGHT_VERIFY.md', null when it carries none.
function recordedDocHash(record) {
  const line = String(record['doc sha256'] || '').trim();
  if (!line) return null;
  const m = line.match(/^([0-9a-fA-F]{64})(?:\s+(\S+))?$/);
  return m ? { hash: m[1].toLowerCase(), name: m[2] || null } : null;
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
  const args = { capture: null, run: null, sectionsOnly: false, claims: false, evidence: false, doc: DOC, hashes: HASHES };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--capture') args.capture = argv[++i];
    else if (arg === '--run') args.run = argv[++i];
    else if (arg === '--sections-only') args.sectionsOnly = true;
    else if (arg === '--claims') args.claims = true;
    else if (arg === '--evidence') args.evidence = true;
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
  // --evidence answers a question only --claims asks, so alone it is refused instead of ignored.
  if (args.evidence && !args.claims) {
    console.error('--evidence needs --claims: it says which file the claim bullets are judged against');
    usage();
    return 2;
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
  // The doc has to quote every pinned marker too: a block trimmed to match a capture that lost a line
  // would otherwise make the same loss invisible from both sides.
  const docMissing = REQUIRED_MARKERS.filter((marker) => !markers.includes(marker));
  check('the doc quotes every marker a capture must have', docMissing.length === 0, docMissing.length ? 'missing: ' + docMissing.join(', ') : REQUIRED_MARKERS.length + ' markers');
  // Whether each section's evidence is a committed capture or only a transcription of one.
  checkUnbacked(docText);
  // And whether its heading agrees with the marker that answer put on the block.
  checkMeasuredHeadings(docText);
  // And whether the prose elsewhere makes the same claim by citing the section.
  checkMeasuredCitations(docText);

  const lines = fs.readFileSync(capturePath, 'utf8').split(/\r?\n/).map((l) => l.replace(/\s+$/, ''));
  const missing = REQUIRED_MARKERS.filter((marker) => !lines.some((line) => line.startsWith(marker)));
  check('the capture has every required section', missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : REQUIRED_MARKERS.length + ' sections');

  const lastLine = lines.filter((line) => line.trim()).pop() || '';
  check('the capture ends with done', lastLine === 'done', lastLine === 'done' ? '' : 'last line: ' + lastLine);

  // --- what 5.4, 5.4.1 and 5.5 say their captures show ---------------------
  if (args.claims) {
    const block55 = fencedBlock(docText, '5.5 ');
    const bullets541 = claimBullets(docText, /^5\.4\.1(\s|$)/);
    const bullets54 = claimBullets(docText, /^5\.4\s/);
    const bullets55 = claimBullets(docText, /^5\.5(\s|$)/);
    checkClaims({ label: '5.4.1', bullets: bullets541, own: lines, ownName: 'the log', log: lines, blocks: { '5.5': block55 } });
    checkClaims({ label: '5.4', bullets: bullets54, own: fencedBlock(docText, '5.4 '), log: lines, blocks: { '5.5': block55 } });
    // 7.5 has no log file, so 5.5's bullets are held to the block they sit under.
    checkClaims({ label: '5.5', bullets: bullets55, own: block55, ownName: 'its own block', log: lines, blocks: { '5.5': block55 } });
    // The table itself, against every bullet in the three sections at once.
    checkRulesUsed([...bullets541, ...bullets54, ...bullets55]);

    // 5.4.1 is the one section whose bullets describe a single committed file, and its verdict only
    // means something if that file is the one being read. --evidence says so and has it checked: a
    // capture under another name has to fail, not be judged as if it were that log. Without --evidence
    // the same bullets judge a fresh capture instead, which is a prediction about that capture, and the
    // note says which file they were applied to.
    const quoted = namedLog(docText, '5.4.1');
    const judged = quoted === null ? null : path.resolve(REPO, quoted);
    if (args.evidence) {
      if (quoted === null) fail('5.4.1 names the log it quotes', 'no `...log` literal under 5.4.1');
      else check('5.4.1: the log it names is the one being judged', samePath(judged, capturePath), samePath(judged, capturePath) ? quoted : 'the doc names ' + quoted + ', this is ' + name);
    } else {
      console.log('note: 5.4.1 applied to ' + name + ', not the log it names' + (quoted === null ? '' : ' (' + quoted + ')') + '; the verdict is a prediction for that capture');
    }
  }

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
    // One check per file, not a pass on the way to the aggregate: a check that can only pass is a
    // check whose name can never be asserted in a fixture.
    check('hash matches the file: ' + entry.name, got === entry.hash, got === entry.hash ? '' : got ? 'now ' + got.slice(0, 12) + '…' : 'no file at ' + file);
    if (got !== entry.hash) stale.push(entry.name + (got ? ' (' + got.slice(0, 12) + '… now)' : ' (no file at ' + file + ')'));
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

      // The prose this verdict was taken against, named by the record: a verdict that cites a revision
      // it did not read is worse than one that cites nothing, so the two hashes have to agree.
      const docHash = recordedDocHash(record);
      const readHash = sha256(args.doc);
      if (!docHash) {
        fail('the run record\'s doc hash matches the prose it was judged against', 'no doc sha256 line in ' + path.basename(runPath) + ' (scan-mcc.ps1 writes it; a run made before that does not have one)');
      } else {
        const agree = docHash.hash === readHash;
        check('the run record\'s doc hash matches the prose it was judged against', agree, agree ? docHash.hash.slice(0, 12) + '…' : 'records ' + docHash.hash.slice(0, 12) + '…, read ' + readHash.slice(0, 12) + '…');
      }
    }
  } else {
    console.log('note: --sections-only, so nothing ties this capture to the hashes');
  }

  // VERIFY_CAPTURE_JSON hands the names to the fixture suite, which proves every check can fail
  // somewhere: a check that only ever passes is indistinguishable from one that tests nothing.
  if (process.env.VERIFY_CAPTURE_JSON) console.log('#names ' + JSON.stringify(judged));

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
