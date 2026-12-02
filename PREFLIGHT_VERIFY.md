# Pre-flight checks: manual verification in Cheat Engine

Run in the **Lua Engine console** (`Table → Lua Engine`, `Ctrl+Alt+L`), where `print` output is visible. Adjust `dir` to your clone.

```lua
dir='C:/path/to/UnrealEngineTools/'
```

`CheckUEAPIPreflight` caches its verdict per **load** of `UEInfoScanner.LUA`: setting an API to `nil` after the scanner is loaded changes nothing, and a passing load stays passing. So nil the API *before* `dofile`, or re-`dofile` to re-probe.

## 0. Run the whole check in one step

`UEAPIPreflightSelfTest.LUA` reports the same verdicts without the rest of the setup below, but it needs `UEInfoScanner.LUA` loaded first: it takes the API lists from the `UEAPIPreflightNeeds` table that file defines, so the report describes the code that is actually loaded instead of a copy of it. With the scanner loaded it needs no process open, and it prints the Cheat Engine version, one row per API as `present`, `MISSING` or `unknown`, whether the control in step 2 holds, and what each guard would report:

```lua
dofile(dir..'UEInfoScanner.LUA')   --the self-test takes its API lists from this
dofile(dir..'UEAPIPreflightSelfTest.LUA')
```

Steps 1-4 stay useful when it disagrees with what you expect, or when you want to see the dialogs themselves.

## 1. Pass on a build with the APIs

```lua
dofile(dir..'UEInfoScanner.LUA')
print('scan   :', CheckUEAPIPreflight(UEAPIPreflightNeeds.scanner))
print('dissect:', CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect))
```

Expected, with **no dialog** at load:

```
scan   :	true
dissect:	true
```

Measured on 7.7.0.10621 (5.4): both lines print `true`, with no dialog at load.

## 2. Control: prove absence is detectable

The two structure-member checks can only work if CE errors on an unknown member/property.

```lua
local s=createStructure('probe')
print(pcall(function() return s.getElementByOffsetExact end))              -- true   function: 0x...
print(pcall(function() return s.getElementByOffsetNoSuchThing end))       -- control holds: false  ...error...
local e=s.addElement()
print(pcall(function() e.DoNotAutoExpand=true end))                       -- true
print(pcall(function() e.DoNotAutoExpandNoSuchThing=true end))            -- control holds: false  ...error...
s.destroy()
```

If either `NoSuchThing` line returns `true`, the member probes cannot detect absence and the guard is blind for that API. That is the state of every build measured so far: on 7.5 an unknown member read returned `nil` instead of raising, and on both 7.5 and 7.7 an unknown property write was accepted, so the write line prints `true`. The `control holds:` comments describe the result a build would need to produce for the property check to mean anything; they are not observations.

## 3. Negative: scanner guard

```lua
savedEnumSectionsOfModule=enumSectionsOfModule
enumSectionsOfModule=nil
dofile(dir..'UEInfoScanner.LUA')
```

Expected dialog at Execute, and the same line printed in the console:

```
This Cheat Engine build is missing: enumSectionsOfModule. Update Cheat Engine to the latest build and reload the script.
```

Restore:

```lua
enumSectionsOfModule=savedEnumSectionsOfModule
dofile(dir..'UEInfoScanner.LUA')
```

## 4. Negative: dissect guard

```lua
savedRegister=registerStructureDissectOverride2
registerStructureDissectOverride2=nil
dofile(dir..'UEInfoScanner.LUA')          -- no dialog: the scanner does not need this API
dofile(dir..'UEInfoStructureDissect.LUA')
print(registerUEngineStructureLookupCallbacks())
```

Expected dialog:

```
This Cheat Engine build is missing: registerStructureDissectOverride2. Update Cheat Engine to the latest build and reload the script.
```

Expected console line:

```
nil	This Cheat Engine build is missing: registerStructureDissectOverride2. Update Cheat Engine to the latest build and reload the script.
```

Restore:

```lua
registerStructureDissectOverride2=savedRegister
dofile(dir..'UEInfoScanner.LUA')
```

On public Cheat Engine 7.5, which lacks all five APIs, none of that nil-ing is needed to see a refusal: the load-time check fired its dialog naming the missing APIs, and both guards returned their missing lists. There the dissect guard names the two absences it can prove — `registerStructureDissectOverride2, getElementByOffsetExact` — because 7.5's elements accept any property name, so `DoNotAutoExpand` reads `unknown` rather than `missing` (see 5.3).

Both negative runs above are measured on 7.5 only. They have not been repeated on 7.7.0.10621: the evidence for that build is the status and guard log in 5.4, which shows a passing run, not the dialog path.

## 5. Real-session checklist

Steps 1-4 are the reference for exact output; this is the order to run them in on a new build.

### 5.1 Self-test on the installed build

```lua
dofile(dir..'UEInfoScanner.LUA')
dofile(dir..'UEAPIPreflightSelfTest.LUA')
```

- Compare the `Cheat Engine:` line with `Help → About`. `unknown` means neither version function works on this build, which is worth noting on its own.
- One row per API reading `present`, `MISSING` or `unknown`, then `control: unknown names raise  ok`, then both guard lines. `unknown` means the probe could not answer — no structure, or an error that does not name the member — and it never blocks a script; only `MISSING` does. Every row `present`, with both guards `ok`, means the pre-flight is a no-op here: the scripts load with no dialog. A row that stays `unknown` because the control cannot answer is also a no-op; 7.7.0.10621 is that case.
- Without `UEInfoScanner.LUA` loaded it prints `UEAPIPreflightNeeds is not loaded` with the `dofile` line and stops, rather than reporting rows it cannot know. (Checked under the Lua VM harness; not yet run in a real session.)
- Rerun after any `nil`-ing experiment. The self-test probes live on every run, unlike `CheckUEAPIPreflight`, whose verdict is cached per load of `UEInfoScanner.LUA`.
- On the portable 7.5.0.7721 build this was measured on, the rows read three `MISSING` and `DoNotAutoExpand unknown`, with `control: unknown names raise  NOT CONFIRMED`. That is 7.5 doing what section 4 describes, not a failure of the run. (Measured before `DoNotAutoExpand` was dropped from the list, so that run printed a fourth row for it; the current self-test prints an advisory line instead.)
- On 7.7.0.10621 the rows read `present` for `enumSectionsOfModule`, `registerStructureDissectOverride2` and `getElementByOffsetExact`, `DoNotAutoExpand unknown`, with the same `control: unknown names raise  NOT CONFIRMED`; both guard lines read `ok` (`UEInfoStructureDissect guard: ok, unknown DoNotAutoExpand`) and no dialog appeared at load. That run also predates the list change; with the current list it reports three `present` rows and `ok` for both guards, plus the advisory line. The whole log is in 5.4.

### 5.2 Detached control: the same verdicts before and after attaching

Step 1 is measured on 7.7.0.10621, run with nothing attached. Steps 2-5 have not been run yet: they say what the code should do, not what was observed.

1. Start Cheat Engine with nothing attached and run the two lines from step 1: no dialog, and `true` for both lists. The probe describes the build, not the process. (On 7.5 both print `false` with the missing list instead; that is section 4's expected output, not a fault.)
2. Control for the other order: attach first (`File → Open Process → <the game you are testing with>`), then run the same two lines. Expect `true` for both lists and no dialog: no verdict should depend on a process being open.
3. Load the table while attached and let its script run. Expect no dialog, and a self-test run afterwards that reports the same rows as 5.1.
4. Switch to another process, or detach and attach again. Expect no dialog and unchanged verdicts, because `CheckUEAPIPreflight` caches per load of `UEInfoScanner.LUA` rather than per process.
5. Negative in the detached state: repeat section 3's `nil`-ing experiment with nothing attached. Expect the dialog to appear anyway, which would show the load-time check is not gated on an open process.

### 5.3 If the control line says NOT CONFIRMED

Find which half failed with the four lines from step 2 — both `NoSuchThing` lines must print `false`; whichever prints `true` is the broken assumption.

- **Property write accepted silently**: this is why `DoNotAutoExpand` is not in the API list. Confirming it would mean writing the property and trusting the answer, but both measured builds — 7.5.0.7721 and 7.7.0.10621 — accept a name that cannot exist just as readily, so the row could only ever read `unknown`, and `unknown` never blocks a script. `UEInfoStructureDissect.LUA` still sets the property best-effort where it builds elements, and the self-test says so in one line. To judge a build by hand, watch whether elements stay collapsed in the dissect window.
- **Unknown member read returns nil instead of raising**: the member rows still distinguish present from absent, but a `MISSING` could be a swallowed error. Confirm with `print(type(s.getElementByOffsetExact))` — `function` or `nil`.
- **A present API reported `MISSING`**: read the error text. Anything other than an unknown member means the probe's assumption is wrong for that build, so note the message before trusting the pre-flight verdict for that member.

Record the `Help → About` version, the failing line and which half failed: that is what settles the assumption, and the verdict for that member is untrustworthy until it is understood.

### 5.4 Measured: Cheat Engine 7.7.0.10621

Run through CE's `autorun` folder, with `print`, `messageDialog` and the log captured to a file: the run directory was a copy of the installed x86_64 build, and both script files came from this branch. The log was taken before `DoNotAutoExpand` was dropped from the list, so it shows a fourth row and a guard line naming it; with the current list the same build prints three `present` rows, `ok` for both guards, and the advisory line.

```
ce=7.7
_VERSION=Lua 5.3
scanner load ok=true err=nil
type CheckUEAPIStatus=function: 000000001253C100 type CheckUEAPIPreflight=function: 0000000011EE6940
raw globals:
  enumSectionsOfModule               function
  registerStructureDissectOverride2  function
  getElementByOffsetExact            nil
  DoNotAutoExpand                    nil
statuses:
  enumSectionsOfModule               present
  registerStructureDissectOverride2  present
  getElementByOffsetExact            present
  DoNotAutoExpand                    unknown
scanner guard -> true / true
dissect guard -> true / true
self-test:
[print] UE API pre-flight self-test
[print] Cheat Engine: 7.7.0.10621
[print] 
[print]   enumSectionsOfModule             present
[print]   registerStructureDissectOverride2 present
[print]   getElementByOffsetExact          present
[print]   DoNotAutoExpand                  unknown
[print]   control: unknown names raise     NOT CONFIRMED
[print] 
[print]   UEInfoScanner guard: ok
[print]   UEInfoStructureDissect guard: ok, unknown DoNotAutoExpand
[print]   note: the control failed, so the member rows rest on nil answers rather than the object refusing unknown names
self-test ok=true err=nil
element write control:
  createStructure ok=true type=userdata
  addElement ok=true type=userdata
  write bogus name ok=true err=nil
  write DoNotAutoExpand ok=true err=nil
done
```

Reading it:

- Three rows are `present`. `getElementByOffsetExact` is `nil` as a global and still `present`, because it is a method on the structure element rather than a global function; the probe reads it where it lives, so the raw-globals list is expected to show `nil` for it.
- `DoNotAutoExpand` stays `unknown` in this log, for the reason 5.3 gives: the element accepted the invented property name as readily as the real one, so the control is `NOT CONFIRMED` and neither write proves anything. Its name is in the 7.7 binary, but `celua.txt` does not document it. That is exactly why it is no longer listed as a requirement and appears only as the self-test's advisory line.
- Both guards are quiet (`true` for the scanner list, `true` for the dissect list) and no load-time dialog fired — the dialog recorder saw no call at all.
- This is the only measured build that has the APIs. At the time of the run it reported three `present` and `DoNotAutoExpand unknown`, because the property write cannot separate a real member from an invented one; the list now names only the three APIs that can be confirmed.

### What 7.7 prints now

With `DoNotAutoExpand` out of the list the fourth row is gone, the dissect guard line reads `ok`, and the self-test closes with the advisory. The block below is the self-test's output for those values, generated under the Lua VM harness: the three statuses are the ones the 7.7 run above recorded, and the version line is copied from that run. It is shown as it appears in the Lua Engine, without the `[print]` prefix the 5.4 capture added, and it has not been re-run in a Cheat Engine session since the list change.

```
UE API pre-flight self-test
Cheat Engine: 7.7.0.10621

  enumSectionsOfModule             present
  registerStructureDissectOverride2 present
  getElementByOffsetExact          present
  control: unknown names raise     NOT CONFIRMED

  UEInfoScanner guard: ok
  UEInfoStructureDissect guard: ok
  note: the control failed, so the member rows rest on nil answers rather than the object refusing unknown names
  note: DoNotAutoExpand is set best-effort by UEInfoStructureDissect.LUA and is not checked: it is a property, and a build that accepts any property name cannot confirm it
```

