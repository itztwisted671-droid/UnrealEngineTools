--Driver for the capture sections quoted in PREFLIGHT_VERIFY.md 5.4 and 5.5: the CE
--version, the raw globals, the statuses, both guards, the dissect registration attempt,
--the self-test output, and the element write control, with every dialog counted.
--Edit ROOT (and LOG) and run it in Cheat Engine, from the autorun folder or through
--Table -> Lua Engine. Function addresses and version strings vary per run, and the
--driver behind the archived captures was not kept, so this reproduces their sections,
--not their bytes. tests/syntax.js parses it, and it has run on Cheat Engine 7.7.0.10621
--with nothing attached (logs/7.7.0.10621-2026-12-02.log); it has not been run against a game
--process. It puts the original print and messageDialog back at the end, so it silences
--dialogs for its own run only.

local ROOT = 'C:/path/to/UnrealEngineTools/'                 --edit: folder holding the three .LUA files
local LOG  = 'C:/path/to/UnrealEngineTools/preflight_log.txt' --edit: capture file, or nil for console only

--one unverified step: if this Lua has no io, nothing is written and the console has all of it
local out
if LOG and io and io.open then
  local ok, file = pcall(io.open, LOG, 'w')
  if ok then out = file end
end

local realPrint = print
local realMessageDialog = messageDialog
local function emit(s)
  if out then
    out:write(s, '\n')
    out:flush()
  end
  realPrint(s)
end

local dialogs = {}
function print(...)
  local parts = {}
  for i = 1, select('#', ...) do parts[i] = tostring((select(i, ...))) end
  emit('[print] ' .. table.concat(parts, ' '))
end

function messageDialog(msg, kind, buttons)
  dialogs[#dialogs + 1] = tostring(msg)
  emit('[messageDialog] ' .. tostring(msg) .. '\t' .. tostring(kind) .. '\t' .. tostring(buttons))
  return 1
end

local NAMES = {
  'enumSectionsOfModule',
  'registerStructureDissectOverride2',
  'getElementByOffsetExact',
  'DoNotAutoExpand',
}

emit('ce=' .. tostring(getCEVersion and getCEVersion() or '?'))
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
  emit(string.format('  %-35s %s', NAMES[i], tostring(CheckUEAPIStatus(NAMES[i]))))
end

local okScanner, msgScanner = CheckUEAPIPreflight(UEAPIPreflightNeeds.scanner)
emit('scanner guard -> ' .. tostring(okScanner) .. ' / ' .. tostring(msgScanner))
local okDissect, msgDissect = CheckUEAPIPreflight(UEAPIPreflightNeeds.dissect)
emit('dissect guard -> ' .. tostring(okDissect) .. ' / ' .. tostring(msgDissect))

local okDissectLoad, dissectErr = pcall(dofile, ROOT .. 'UEInfoStructureDissect.LUA')
emit('dissect load ok=' .. tostring(okDissectLoad) .. ' err=' .. tostring(dissectErr))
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

--hand both globals back before exiting, or every later script in the session stays silenced
print = realPrint
messageDialog = realMessageDialog

if out then out:close() end
