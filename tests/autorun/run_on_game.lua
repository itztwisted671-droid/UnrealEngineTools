--Attaches Cheat Engine to a running game, then hands the capture to the driver named in
--DRIVER. Edit ROOT (the folder holding the three .LUA files), TARGET (process name), LOG
--(attach log, or nil for console only) and DRIVER (preflight_driver.lua, or a configured copy
--of it whose own ROOT and LOG already point at this folder and capture file). Run it from
--Cheat Engine's autorun folder, or
--through Table -> Lua Engine:  dofile('<ROOT>/tests/autorun/run_on_game.lua')
--A failed attach stops with one dialog and loads neither script, so no capture is written
--that could be mistaken for a scan of the game. It has not been exercised on a game process:
--tests/syntax.js parses it, nothing more.

local ROOT   = 'C:/path/to/UnrealEngineTools/'
local TARGET = 'MCC-Win64-Shipping.exe'
local LOG    = nil --edit: attach log path, or nil
local DRIVER = ROOT .. 'tests/autorun/preflight_driver.lua' --edit: a configured copy works too

local out
if LOG and io and io.open then
  local ok, file = pcall(io.open, LOG, 'w')
  if ok then out = file end
end

local function say(s)
  if out then
    out:write(s, '\n')
    out:flush()
  end
  print(s)
end

say('target=' .. TARGET)
local pid = getProcessIDFromProcessName and getProcessIDFromProcessName(TARGET)
say('pid=' .. tostring(pid))

local okOpen, opened = false, false
if pid and pid ~= 0 then
  okOpen, opened = pcall(openProcess, pid)
end
say('openProcess ok=' .. tostring(okOpen) .. ' opened=' .. tostring(opened))
say('opened process id=' .. tostring(getOpenedProcessID and getOpenedProcessID() or '?'))
if out then out:close() end

if not (okOpen and opened) then
  messageDialog('Could not attach to ' .. TARGET .. '. Start the game first, then run this again: nothing was scanned.', mtError, mbOK)
  return
end

local okDriver, driverErr = pcall(dofile, DRIVER)
if not okDriver then
  messageDialog('preflight driver failed: ' .. tostring(driverErr) .. ' (' .. DRIVER .. ')', mtError, mbOK)
end
