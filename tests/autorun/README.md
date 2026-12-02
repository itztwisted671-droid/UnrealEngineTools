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

## Hashes and the archived logs

`script-hashes.txt` lists the sha256 of the three scripts the driver loads; regenerate it after
any change to them. The two older captures quoted in `PREFLIGHT_VERIFY.md` have no log file in
this repo, so they can be read but not diffed against a fresh run; the 2026-12-02 run on
7.7.0.10621 is committed as `logs/7.7.0.10621-2026-12-02.log`.
