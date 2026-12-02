--Autorun driver for the capture sections quoted in PREFLIGHT_VERIFY.md 5.4 and 5.5.
--Copy this file into Cheat Engine's autorun folder, edit ROOT and LOG below, start
--Cheat Engine, and read the log. It emits the same sections those captures show:
--the CE version, the raw globals, the statuses, both guards, the self-test output,
--the dissect registration attempt, the element write control, and a dialog count.
--
--It is not byte-identical to those captures: function addresses and the CE version
--strings change per run, and the driver that produced them was not kept. Treat the
--section labels as the contract, not the exact text.
--
--This file was added to the repo without a Cheat Engine build to run it against, so
--it is syntax checked (tests/syntax.js) but has not been executed on CE.

local ROOT = 'C:/path/to/UnrealEngineTools/'                 -- edit: folder holding the three .LUA files
local LOG  = 'C:/path/to/UnrealEngineTools/preflight_log.txt' -- edit: where the capture is written

local lines = {}
local sink = nil
do
  --CE may not expose io at all; then the console still gets every line
  local ok, file = pcall(function() return io.open(LOG, 'w') end)
  if ok and file then sink = file end
end

local function emit(s)
  lines[#lines + 1] = s
  if sink then
    sink:write(s, '\n')
    sink:flush()
  end
end

local dialogs = {}
local realPrint = print
function print(...)
  local parts = {}
  for i = 1, select('#', ...) do parts[i] = tostring((select(i, ...))) end
  local line = '[print] ' .. table.concat(parts, ' ')
  emit(line)
  realPrint(line)
end

mtError = mtError or 1
mbOK = mbOK or 2
function messageDialog(msg, kind, buttons)
  local text = tostring(msg)
  dialogs[#dialogs + 1] = text
  local line = '[messageDialog] ' .. text .. '\t' .. tostring(kind) .. '\t' .. tostring(buttons)
  emit(line)
  realPrint(line)
  return 1
end

local NAMES = {
  'enumSectionsOfModule',
  'registerStructureDissectOverride2',
  'getElementByOffsetExact',
  'DoNotAutoExpand',
}

emit('ce=' .. tostring(getCEVersion and getCEVersion() or 'no getCEVersion'))
emit('_VERSION=' .. tostring(_VERSION))

local okLoad, loadErr = pcall(dofile, ROOT .. 'UEInfoScanner.LUA')
emit('scanner load ok=' .. tostring(okLoad) .. ' err=' .. tostring(loadErr))
emit('type CheckUEAPIStatus=' .. tostring(CheckUEAPIStatus) .. ' type CheckUEAPIPreflight=' .. tostring(CheckUEAPIPreflight))
emit('dialogs after scanner load=' .. #dialogs)

emit('raw globals:')
for i = 1, #NAMES do
  emit(string.format('  %-35s %s', NAMES[i], type(_G[NAMES[i]])))
end

emit('statuses:')
for i = 1, #NAMES do
  local state = CheckUEAPIStatus(NAMES[i])
  emit(string.format('  %-35s %s', NAMES[i], tostring(state)))
end

local okScanner, msgScanner = CheckUEAPIPreflight(UEAPIPreflightNeeds.scanner)
emit('scanner guard -> ' .. tostring(okScanner) .. ' / ' .. tostring(msgScanner))
local okDissect, msgDissect = CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect)
emit('dissect guard -> ' .. tostring(okDissect) .. ' / ' .. tostring(msgDissect))

local okDissectLoad, dissectLoadErr = pcall(dofile, ROOT .. 'UEInfoStructureDissect.LUA')
emit('dissect load ok=' .. tostring(okDissectLoad) .. ' err=' .. tostring(dissectLoadErr))
emit('dialogs after dissect load=' .. #dialogs)

emit('dissect registration:')
local okCall, returned, callErr = pcall(registerUEngineStructureLookupCallbacks)
emit(string.format('  call ok=%s returned=%s / %s', tostring(okCall), tostring(returned), tostring(callErr)))
emit('  dialogs after registration attempt=' .. #dialogs)

emit('self-test:')
local okSelf, selfErr = pcall(dofile, ROOT .. 'UEAPIPreflightSelfTest.LUA')
emit('self-test ok=' .. tostring(okSelf) .. ' err=' .. tostring(selfErr))
emit('dialogs total=' .. #dialogs)

emit('element write control:')
local okStructure, s = pcall(createStructure, 'UE API pre-flight driver')
emit(string.format('  createStructure ok=%s type=%s', tostring(okStructure), type(s)))
if okStructure and s then
  local okElement, e = pcall(function() return s.addElement() end)
  emit(string.format('  addElement ok=%s type=%s', tostring(okElement), type(e)))
  if okElement and e then
    local okBogus, bogusErr = pcall(function() e.UEAPIPreflightUnknownProperty = true end)
    emit(string.format('  write bogus name ok=%s err=%s', tostring(okBogus), tostring(bogusErr)))
    local okProperty, propertyErr = pcall(function() e.DoNotAutoExpand = true end)
    emit(string.format('  write DoNotAutoExpand ok=%s err=%s', tostring(okProperty), tostring(propertyErr)))
  end
  pcall(function() s.destroy() end)
end

emit('done')
if sink then sink:close() end
