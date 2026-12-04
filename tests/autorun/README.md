# Autorun driver for the PREFLIGHT_VERIFY captures

`preflight_driver.lua` emits the sections quoted in `PREFLIGHT_VERIFY.md` 5.4 and 5.5: the CE
version, `scanner load`, `raw globals`, `statuses`, both guard lines, `dissect load`,
`dissect registration`, the self-test as `[print]` lines, every `[messageDialog]` with its
`mtError`/`mbOK` arguments, `dialogs total`, and the element write control.

It has run once, on Cheat Engine 7.7.0.10621 with nothing attached; the log is
`logs/7.7.0.10621-2026-12-02.log`. `tests/syntax.js` parses it. It has not been run against a
game process.

## Running it

1. Edit `ROOT` (and `LOG`, or set it to `nil` to keep to the console).
2. Copy the file into Cheat Engine's `autorun` folder, or load it in `Table → Lua Engine`.
   The archived runs used a copy of the build, so the installed CE was not touched.
3. Commit the log with `script-hashes.txt` regenerated at that same commit, so the capture
   names the scripts it ran.

Function addresses and version strings differ per run, and the driver behind the archived
captures was not kept: expect the same sections, not the same bytes. If Cheat Engine's Lua
has no `io`, no file is written and every line is printed instead.

The driver overrides `print` and `messageDialog` to count them, so the capture affects its
own run only: both are put back before it exits, and any later script's dialogs print as
usual. If the run is interrupted partway, restore or restart Cheat Engine before using it.

## Running it against a game

`run_on_game.lua` is the entry point when the game is already running: it attaches by process
name, writes the attach log, and only then `dofile`s the driver named in its `DRIVER` constant,
so a failed attach shows one dialog and writes no capture that could pass for a scan. It has
not been exercised on a game process; `tests/syntax.js` parses it, nothing more.

1. Set `ROOT`, `TARGET`, `LOG` and `DRIVER` in `run_on_game.lua`. `DRIVER` defaults to
   `preflight_driver.lua` beside it and can name a configured copy instead; whichever it names
   must have its own `ROOT`/`LOG` set, or it loads the placeholder paths.
2. Start the game with its anti-cheat off, then run `run_on_game.lua` through the autorun folder
   or `Table → Lua Engine`.
3. Commit the attach log and the capture together with `script-hashes.txt`.

The default target, `MCC-Win64-Shipping.exe`, is documented from Steam's own launch manifest
rather than assumed. Read from `Steam\appcache\appinfo.vdf` (app `976730`, "Halo: The Master Chief
Collection") on this install, Steam lists three entries:

| Steam launch option | Executable | Arguments |
| --- | --- | --- |
| option1 | `mcclauncher.exe` | none |
| option2, "Halo: MCC Anti-Cheat Disabled (Mods and Limited Services)" | `mcc\binaries\win64\mcc-win64-shipping.exe` | `-no-eac` |
| option3 | `mcc\binaries\win64\mcc.exe` | none |

Option3 is listed here because the manifest has it, not because it can be run: this install has no
`mcc\binaries\win64\mcc.exe` on disk, so that entry points at nothing.

So the anti-cheat-disabled entry starts the shipping executable directly, not the launcher, and it
passes `-no-eac` itself: the process the runner looks for is the file that entry runs, and the
command line carries the flag the refusal check looks for. The manifest writes the path in lower
case while the installed file is `MCC\Binaries\Win64\MCC-Win64-Shipping.exe`; `Get-Process -Name`
is case-insensitive, so the two name the same binary.

### One command

`scan-mcc.ps1` does steps 1 and 2 by itself: it writes configured copies of both scripts, installs
the wrapper in Cheat Engine's `autorun` folder, waits for the capture to say `done`, removes the
autorun copy and prints both logs.

    powershell -NoProfile -ExecutionPolicy Bypass -File tests/autorun/scan-mcc.ps1

The script keeps no machine-specific paths. It derives the repo root from its own location, so it
only works from inside `tests/autorun`, and it looks for Cheat Engine in the usual install folders
(or takes `-CheatEngine <path>`). Configured copies, the two logs and `run.txt` go to
`%TEMP%\ue-preflight` (`-OutDir` to change it), so a run leaves the working tree clean.

`run.txt` records what a run was made of and how it ended: the Cheat Engine executable, its file
version and sha256; the target's process name, pid, start time, executable path, file version and
sha256; its command line; whether the module list could be read; whether `EasyAntiCheat` was loaded
(`unknown`, not `no`, when the list could not be read); the capture path; the hashes of the driver
and scripts the run used; the sha256 of `PREFLIGHT_VERIFY.md`, the prose those verdicts were taken
against, named beside the script hashes; the two verdicts of `tests/verify-capture.js` on the capture;
and the final exit code. It is written for every run that gets as far as looking for the game, refusals included,
so a failed run can be audited without keeping the console output.

The capture is judged twice as part of the run, and each judgement gets its own line, because they
answer different questions. Once the capture has finished, `scan-mcc.ps1` calls
`tests/verify-capture.js` on it and records `capture verdict` — the section markers a capture must
carry, which are pinned in the verifier rather than read out of the doc, so trimming a line from both
places cannot shrink what a capture has to contain — the hashes the run used and the record that ties
them together — as `pass (n checks)`, `fail: n checks failed: …`,
`not judged (no capture finished)`, or `not checked (…)` when no `node` or `bun` is on `PATH`. A
failing verdict is bounded in the record: it names the count and the first two failures, cut short,
while the console lists every failing check, so a capture that contradicts a dozen claims does not
write a paragraph into `run.txt`. It
then calls the same verifier again with `--sections-only --claims` and records `claims verdict`: how
that capture stands against the numbers 5.4, 5.4.1 and 5.5 quote. A capture from another build can
satisfy every section and still disagree with those numbers, and then only `claims verdict` fails.
Neither verdict changes the exit code: the run reports what it found, and what it found is visible
in `run.txt` without a second command. Because the verifier reads `run.txt` itself, that file is
written before the verdicts are taken and rewritten with them.

The capture is named after both builds, `run-capture-<cheat engine version>-<game version>.txt`, so
a log names the Cheat Engine and game versions that produced it; `unknown-game` appears when the game
was not running. The name is the build pair, so a later run on the same pair replaces the file: the
script prints `replacing earlier capture` and removes it before starting, so a stale `done` cannot be
read as this run's result, and `run.txt` states which run is current.

It only ever stops the Cheat Engine it launched itself, by the PID it recorded, plus that
process's children: a Cheat Engine window you already have open with your own table is left
alone. If `-Force` replaced an autorun file that was already there, that file is copied into the
run folder first and put back afterwards (the backup path is printed, in case a run is cut short
before the restore).
If a run is killed between installing that copy and putting the file back, the run folder's
`autorun-backup-*.lua` is the only copy of what was there. The next run that finds the file already
present says so and names the way back: `-Recover` copies the newest backup in `-OutDir` over Cheat
Engine's autorun file without starting anything or needing the game, and exits 0 — saying
`already in place` when the file already matches and `nothing to recover` when the folder holds no
backup — or 7 when the copy fails and the file is left changed. Without a Cheat Engine to locate the
autorun folder it exits 4, but prints the newest backup it found, so the file can still be put back
by hand. It writes no `run.txt`, so the record of the run that failed survives it.

It refuses to attach unless three things hold **for the process being opened**: the command line has
`-no-eac`; its module list was actually read and shows no `EasyAntiCheat` module; and no
`EasyAntiCheat*` or `start_protected_game` process is in its ancestry. The flag alone has been seen
with anti-cheat still live, an empty module list counts as unreadable rather than clean (for a
process out of reach, `Get-Process` returns no exception and no entries), and a process started by
EAC's own launcher is protected whatever its command line says. A launcher that has already exited
leaves no ancestry to walk — as happens when `mcclauncher.exe` starts the game and quits — so that
last check is one signal rather than proof.

An `EasyAntiCheat*` service running anywhere on the machine does **not** refuse a run: it can be left
over from another game and protects nothing on its own. Its state is still written to `run.txt`, and
the console prints it as a note, but only evidence tied to the target process blocks. `-Force`
overrides every refusal.

One combination is neither a clean pass nor a refusal: `-no-eac` on the command line, no
`EasyAntiCheat` module, no EAC launcher in the ancestry, **and** an `EasyAntiCheat*` service still
running. The run proceeds, because none of the per-process evidence says this game is protected. The
console prints one `WARNING: possible false allow` line that carries both the service state and the
warning (the separate machine-wide note is not repeated in that case), and `run.txt` records
`EasyAntiCheat warning: possible false allow: …` with the service state and `EasyAntiCheat_EOS.exe`
pid when that process exists. A pass in that state is not proof that anti-cheat is off — check which
entry you launched. Flags: `-DryRun` prints the configured lines and writes nothing,
`-ConfigureOnly` writes them without launching Cheat Engine, `-Force` overrides the refusals,
`-Wait <seconds>` polls for the target instead of exiting 2 at once (default 0, so a run still fails
fast unless asked otherwise; dry runs and configure-only runs never wait), `-Timeout <seconds>` caps
the wait for the capture (default 600; the run then stops Cheat Engine and exits 6).
Exit codes: 2 game missing or scripts missing, 3 not verifiably anti-cheat-free, 4 no Cheat Engine
or no `autorun` folder, 5 `autorun` copy already present, 6 the run ended without `done`, 7 the
`autorun` folder could not be put back the way it was found. Exit 7 wins over the capture result:
if the backup could not be restored the run fails even when the scan itself finished.

## Automated checks

`tests/run.sh` parses the `.LUA` files and runs the mock scenarios in `tests/preflight.js`. On
Windows it also runs `tests/autorun/scan-mcc.tests.ps1`, which drives `scan-mcc.ps1` end to end with
no game and no real Cheat Engine: a copy of Windows PowerShell stands in for the game (its command
line carries `-no-eac` or not) and a `.cmd` stub stands in for `cheatengine-x86_64.exe`, writing the
attach log and capture the way the Lua files would. The runner's `-OutDir` is inside a sandbox under
`%TEMP%`, so nothing outside it is written. The cases cover the wait (found and timed out), a refusal
without `-no-eac`, both exit 4 paths (no Cheat Engine found, and a Cheat Engine with no `autorun`
folder beside it), the exit 5 refusal when an `autorun` file is already there and `-Force` was not
given (leaving that file untouched), the verdict a run records for its own capture (a fail for the stub's
`done`, a pass when the stub writes the committed 7.7 log, and `not checked (no node or bun on PATH)`
with `PATH` narrowed for that run, which must still be printed and still leave the capture in place,
and `not checked (tests/verify-capture.js is missing)` reached by running a copy of the runner from a
fake repo whose `tests/` has no verifier, so the real one is never moved and its hash is checked
before and after),
the false-allow warning, the capture name built from both builds, `run.txt`, the
kill scope (its own Cheat Engine stopped, another one left alone), the `-Timeout` expiry that exits
6 when no capture ever arrives, and autorun restore and removal,
including both failed-restore branches — the backup deleted mid-run, and the backup intact while the
copy back throws because another process holds the file open. Both assert the `AUTORUN FILE LEFT
CHANGED` banner and exit 7 even though the capture finished.

Run it alone with
`powershell -NoProfile -ExecutionPolicy Bypass -File tests/autorun/scan-mcc.tests.ps1`; add `-Keep`
to leave the sandbox and print its path. `-Runner <path>` judges another copy of the runner instead,
for a deliberate fault, and `-Emit <path>` writes the assertions and whether each ran as JSON.

The run ends with an audit of that file's own assertions. Every `Check` written there has to have run
in some case: a check no case reaches can neither pass nor fail, so it contributes nothing to the
verdict while still looking like coverage. The four assertions about the antivirus warning are
declared machine-dependent instead, because whether they run depends on a service being live on the
machine. Adding a `Check` in a branch no case takes now fails the suite with the line it sits on.

## Hashes and the archived logs

`script-hashes.txt` lists the sha256 of the driver and the three scripts it loads; regenerate it
after any change to them, with the command in its header. The two older captures quoted in
`PREFLIGHT_VERIFY.md` have no log file in this repo, so they can be read but not diffed against a
fresh run; the 2026-12-02 run on 7.7.0.10621 is committed as
`logs/7.7.0.10621-2026-12-02.log`.

## Judging a capture by check

`tests/verify-capture.js` judges a capture instead of a reader doing it. It reads the sections
`PREFLIGHT_VERIFY.md` 5.4 and 5.5 record, takes the label from each line (the value is left free,
since it differs between builds), and fails if the capture is missing one or does not end with
`done`. It also recomputes every hash in `script-hashes.txt` against the file it names.

```
node tests/verify-capture.js --capture "%TEMP%\ue-preflight\run-capture-7.7-1.3528.txt"
```

Given a capture, it looks for `run.txt` beside it and checks that the record names this capture
and carries the same hashes, which is what ties the log to the driver and scripts that produced
it: `scan-mcc.ps1` now writes a `script hashes` line for that purpose. The same read compares the
record's `doc sha256` with the `PREFLIGHT_VERIFY.md` it was given, and fails when they differ, so a
verdict cannot name a revision of the prose it was not taken against. It also keeps each block
honest about where it came from: a section that names a log the repo holds must not carry an
`**Unbacked:**` line, and one that names none has to carry it, while a heading that says `Measured`, or a
sentence that calls it measured while citing it, in parentheses or by name after a preposition and
even wrapped across lines, may not sit above a block carrying that line, so heading, prose and marker cannot tell different stories
about one block. A capture with no run record, or one made before those lines existed, fails the provenance checks; `--sections-only`
judges the sections and the hash file alone and says so in its output. `tests/verify-capture.test.js` also
proves every check can fail: it reads the name of each check the verifier judged (`VERIFY_CAPTURE_JSON`
makes the verifier print them), records which names a fixture made fail, and fails when a check that ran
was never made to fail. A check that only ever passes cannot be told apart from one that tests nothing,
which is how a check reading undefined capture groups kept passing here. Because that inventory only
knows what ran, the verifier also reports the source line each check is written on, and the suite fails
on any line of `verify-capture.js` with a `check`/`fail`/`pass` call that no run reached. That is line
evidence rather than name matching: a name shared with a live check cannot hide a dead one. Exit 0 when it passes, 1
when it does not, 2 on bad usage.

With `--claims`, `--evidence` says the capture passed on the command line is the log 5.4.1 quotes: the
file that section names is read out of it and compared with the capture, so a log pointed at under
another name fails instead of passing as that evidence, and a 5.4.1 that names no log fails outright.
Without it - a run judging a fresh capture - 5.4.1's bullets are a prediction for that capture and the
output says which file they were applied to. A lone `--evidence` is a usage error: it asks a question
only `--claims` puts, so refusing it beats ignoring it.

`--claims` holds the bullets under 5.4, 5.4.1 and 5.5 to the captures they quote. 5.4's bullets are
checked against the block they sit under (there is no log file for that older run), 5.4.1's against
the log passed on the command line, 5.5's against the block it sits under (7.5 has no log file
either), and a literal that cites another capture - `` `dialogs total=2` (5.5) `` - is checked against
that one instead, while a literal with no citation is checked against its own section's capture, so a
passing mention of another section cannot re-aim one. A
backticked capture line must appear, both guard readings must match the guard lines, the number in
"three `present` rows" must match the rows, a member row or section label must exist, and a name
5.4.1 says has no row and no guard line must have neither — the advisory note that mentions it is
not a row. 5.5 adds the refusals it quotes: both guards must read `false`, each must name the APIs
its own caller needs and not the other's, the self-test's printed version and "three `MISSING`"
must match the block, the dialog count must equal both the `dialogs total=` tally and the number of
`[messageDialog]` lines, `dialogs after dissect load` must hold the value the bullet gives, the
`DoNotAutoExpand` advisory line must exist with no row, and the registration call must have returned
the value quoted. Every bullet in all three sections must also be recognised by one of those rules:
a reworded or newly added one that matches none fails with `this bullet is checked by a rule`,
instead of passing because nothing examined it. The table is checked the other way round too, once
all three sections are read: a rule that no bullet matches fails with `a bullet uses the rule for`,
so a matcher the prose has moved away from cannot sit in it untested. Rewrite a claim, the block,
the log or a bullet and the check fails, so no section can drift from what it quotes.

`tests/run.sh` runs it on the committed 7.7 log with
`--sections-only`, so the parser and the hash file cannot rot unnoticed, and then runs
`tests/verify-capture.test.js`, which writes a run record beside that same log in a temp directory
and covers the strict path: a truthful record passes, while an altered hash, a dropped entry, a
record naming another capture and no record at all each fail with the message that says why.
