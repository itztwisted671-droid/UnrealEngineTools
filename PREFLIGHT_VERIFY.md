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

## 1. Pass on a current build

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

## 2. Control: prove absence is detectable

The two structure-member checks can only work if CE errors on an unknown member/property.

```lua
local s=createStructure('probe')
print(pcall(function() return s.getElementByOffsetExact end))              -- true   function: 0x...
print(pcall(function() return s.getElementByOffsetNoSuchThing end))       -- false  ...error...
local e=s.addElement()
print(pcall(function() e.DoNotAutoExpand=true end))                       -- true
print(pcall(function() e.DoNotAutoExpandNoSuchThing=true end))            -- false  ...error...
s.destroy()
```

If either `NoSuchThing` line returns `true`, the member probes cannot detect absence and the guard is blind for that API.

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

Both negative runs also work unmodified on public Cheat Engine 7.5, which lacks all five APIs. There the dissect guard names the two absences it can prove — `registerStructureDissectOverride2, getElementByOffsetExact` — because 7.5's elements accept any property name, so `DoNotAutoExpand` reads `unknown` rather than `missing` (see 5.3).

## 5. Real-session checklist

Steps 1-4 are the reference for exact output; this is the order to run them in on a new build.

### 5.1 Self-test on the installed build

```lua
dofile(dir..'UEInfoScanner.LUA')
dofile(dir..'UEAPIPreflightSelfTest.LUA')
```

- Compare the `Cheat Engine:` line with `Help → About`. `unknown` means neither version function works on this build, which is worth noting on its own.
- One row per API reading `present`, `MISSING` or `unknown`, then `control: unknown names raise  ok`, then both guard lines. `unknown` means the probe could not answer — no structure, or an error that does not name the member — and it never blocks a script; only `MISSING` does. Every API present with both guards `ok` means the pre-flight is a no-op here: the scripts should load with no dialog.
- Without `UEInfoScanner.LUA` loaded it prints `UEAPIPreflightNeeds is not loaded` with the `dofile` line and stops, rather than reporting rows it cannot know.
- Rerun after any `nil`-ing experiment. The self-test probes live on every run, unlike `CheckUEAPIPreflight`, whose verdict is cached per load of `UEInfoScanner.LUA`.
- On the portable 7.5.0.7721 build this was measured on, the rows read three `MISSING` and `DoNotAutoExpand unknown`, with `control: unknown names raise  NOT CONFIRMED`. That is 7.5 doing what section 4 describes, not a failure of the run.

### 5.2 Detached control: the same verdicts before and after attaching

1. Start Cheat Engine with nothing attached and run the two lines from step 1: no dialog, and `true` for both lists. The probe describes the build, not the process. (On 7.5 both print `false` with the missing list instead; that is section 4's expected output, not a fault.)
2. Control for the other order: attach first (`File → Open Process → <the game you are testing with>`), then run the same two lines. Still `true`, still no dialog, so no verdict depends on a process being open.
3. Load the table while attached and let its script run: no dialog, and the self-test you run afterwards reports the same rows as 5.1.
4. Switch to another process, or detach and attach again: no dialog appears and the verdicts do not change, because `CheckUEAPIPreflight` caches per load of `UEInfoScanner.LUA` rather than per process.
5. Negative in the detached state: repeat step 3's `nil`-ing experiment with nothing attached. The dialog must still appear, which shows the load-time check is not gated on an open process.

### 5.3 If the control line says NOT CONFIRMED

Find which half failed with the four lines from step 2 — both `NoSuchThing` lines must print `false`; whichever prints `true` is the broken assumption.

- **Property write accepted silently**: the probe writes a name that cannot exist before trusting the answer, so on such a build the `DoNotAutoExpand` row reads `unknown` and never blocks a script. Confirm by hand in the dissect window, or against the Cheat Engine release that introduced the property.
- **Unknown member read returns nil instead of raising**: the member rows still distinguish present from absent, but a `MISSING` could be a swallowed error. Confirm with `print(type(s.getElementByOffsetExact))` — `function` or `nil`.
- **A present API reported `MISSING`**: read the error text. Anything other than an unknown member means the probe's assumption is wrong for that build, so note the message before trusting the pre-flight verdict for that member.

Record the `Help → About` version, the failing line and which half failed: that is what settles the assumption, and the verdict for that member is untrustworthy until it is understood.
