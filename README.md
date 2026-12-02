# MCC auto-activation

`MCCAutoActivate.LUA` waits for `MCC-Win64-Shipping.exe` to resolve and then switches on one Address List record. It needs Cheat Engine 7.x and no other script.

## Install it into the table

1. Open the table in Cheat Engine.
2. `Table → Show Cheat Table Lua Script`.
3. Paste the whole of `MCCAutoActivate.LUA` into that window and press `Execute`.
4. Save the table, so the script runs every time the table is opened.

Keeping it in the table's Lua script is the point: it runs on table load and on every process open, so it works whether the game was attached before or after the table was opened.

## Keep these two values in step with the table

The script knows the table through two literals at the top:

```lua
local processName = "MCC-Win64-Shipping.exe"
local recordDescription = "Multiplier Don't Decrease"
```

- `processName` is the process the table attaches to.
- `recordDescription` must match the record's description in the Address List exactly.

Rename either in the table without updating the script and activation silently stops doing anything: a missing record prints `Auto-activation error: Record '<name>' not found.`, and a module that never resolves prints `Auto-activation skipped: <process> did not resolve within 60000 ms.`

## What it does

- Adds the process to Cheat Engine's auto-attach list, once per load.
- Waits for the module on a single 250 ms timer chain, giving up after 60 s, so a slow start waits instead of activating too early.
- Enables the record then, including when the table is opened while Cheat Engine is already attached.

Not yet run in a real Cheat Engine session: the timer chain, the process filtering and the load-time check have only been exercised with mocked Cheat Engine globals.
