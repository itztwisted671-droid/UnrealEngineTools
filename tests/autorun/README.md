# Autorun driver for the PREFLIGHT_VERIFY captures

`preflight_driver.lua` emits the sections quoted in `PREFLIGHT_VERIFY.md` 5.4 and 5.5: the CE
version, `scanner load`, the type line, `raw globals`, `statuses`, both guard lines, `dissect load`,
`dissect registration`, the self-test output as `[print]` lines, every `[messageDialog]` with its
`mtError`/`mbOK` arguments, `dialogs total`, and the element write control.

## Running it

1. Edit `ROOT` and `LOG` at the top of the script.
2. Copy the file into Cheat Engine's `autorun` folder (next to `cheatengine-x86_64.exe`).
3. Start Cheat Engine and read the log. The 7.5 record came from a copy of the portable
   7.5.0.7721 build; the 7.7 record from a copy of the installed x86_64 build, so the installed
   CE is not touched.
4. Commit the log together with `script-hashes.txt` regenerated at that same commit, so the
   capture names the scripts it ran.

## What the log does not tell you

Function addresses and the CE version strings differ per run; the archived 5.4 and 5.5 blocks came
from a driver that was not kept, so this one reproduces their sections, not their bytes. `io` is
not guaranteed to exist in Cheat Engine's Lua: if the file is not written, every line is still
printed to the console, which can be captured instead.

The two archived captures are quoted in `PREFLIGHT_VERIFY.md`; their original log files are not in
this repo, so they cannot be diffed against a fresh run, only read.

## Hashes

`script-hashes.txt` lists the sha256 of the three scripts the driver loads. Regenerate it after any
change with:

    sha256sum UEInfoScanner.LUA UEAPIPreflightSelfTest.LUA UEInfoStructureDissect.LUA
