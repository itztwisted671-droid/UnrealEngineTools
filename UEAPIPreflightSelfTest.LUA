--UE API pre-flight self-test for UEInfoScanner.LUA / UEInfoStructureDissect.LUA
--Load UEInfoScanner.LUA first, then run this file or paste it into the Lua Engine console
--(Table -> Lua Engine) and press Enter. It prints the CE version, the status of each API the scripts need,
--and what each script's guard would report.
--The statuses are not probed here: they come from CheckUEAPIStatus in the loaded UEInfoScanner.LUA, so the
--report cannot disagree with the guards, and the API lists come from its UEAPIPreflightNeeds table.
--Needs no process open and changes nothing: the control structure is thrown away afterwards

local function ceVersion()
  local ok, raw, parts = pcall(getCheatEngineFileVersion)
  if ok and type(parts) == 'table' and parts.major then
    return string.format('%d.%d.%d.%d', parts.major, parts.minor, parts.release, parts.build)
  end
  local ok2, v = pcall(getCEVersion)
  if ok2 and tonumber(v) then
    return tostring(v)
  end
  return 'unknown'
end

local needs = UEAPIPreflightNeeds
if type(needs) ~= 'table' or type(needs.scanner) ~= 'table' or type(needs.dissect) ~= 'table' then
  print('UE API pre-flight self-test')
  print('Cheat Engine: ' .. ceVersion())
  print('')
  print('  UEAPIPreflightNeeds is not loaded, so the API lists are unknown. Load UEInfoScanner.LUA first:')
  print("  dofile('C:/path/to/UnrealEngineTools/UEInfoScanner.LUA')")
  print('  then run this again.')
  return
end

if type(CheckUEAPIStatus) ~= 'function' then
  print('UE API pre-flight self-test')
  print('Cheat Engine: ' .. ceVersion())
  print('')
  print('  UEInfoScanner.LUA does not provide CheckUEAPIStatus. Load the current UEInfoScanner.LUA first:')
  print("  dofile('C:/path/to/UnrealEngineTools/UEInfoScanner.LUA')")
  return
end

--one row per distinct API, in the order the two guards ask for them
local needed, seen = {}, {}
local function addNeeds(names)
  for i = 1, #names do
    local name = names[i]
    if not seen[name] then
      seen[name] = true
      table.insert(needed, name)
    end
  end
end
addNeeds(needs.scanner)
addNeeds(needs.dissect)

local status, unprobed = {}, {}
for i = 1, #needed do
  local state, probed = CheckUEAPIStatus(needed[i])
  --false means the loaded scanner has a probe table without a row for this name. An older scanner returns
  --one value only, and then this check knows nothing and stays quiet
  if probed == false then table.insert(unprobed, needed[i]) end
  status[needed[i]] = state
end

--a needs entry with no probe row can only read 'unknown', which never blocks, so a row for it would be a
--report that means nothing: stop with an error instead of printing it
if #unprobed > 0 then
  print('UE API pre-flight self-test')
  print('Cheat Engine: ' .. ceVersion())
  print('')
  print('  ERROR: no probe in UEInfoScanner.LUA for: ' .. table.concat(unprobed, ', '))
  print('  A name without a probe reads unknown and never blocks, so the rows would not mean anything. Add the probe or drop the name.')
  return
end

--control: the member rows only mean something if the structure object refuses names it does not have
local control = false
local okStructure, s = pcall(createStructure, 'UE API pre-flight control')
if okStructure and s then
  local okAdd, e = pcall(function() return s.addElement() end)
  control = (not pcall(function() return s.getElementByOffsetNoSuchThing end))
    and e ~= nil
    and (not pcall(function() e.DoNotAutoExpandNoSuchThing = true end))
  pcall(function() s.destroy() end)
end

local shown = {present = 'present', missing = 'MISSING', unknown = 'unknown'}

local function line(label, state)
  print(string.format('  %-32s %s', label, state))
end

local function verdict(label, names)
  local missing, unknown = {}, {}
  for i = 1, #names do
    local state = status[names[i]]
    if state == 'missing' then
      table.insert(missing, names[i])
    elseif state ~= 'present' then
      table.insert(unknown, names[i])
    end
  end
  if #missing > 0 then
    print('  ' .. label .. ': reports missing ' .. table.concat(missing, ', '))
  elseif #unknown > 0 then
    print('  ' .. label .. ': ok, unknown ' .. table.concat(unknown, ', '))
  else
    print('  ' .. label .. ': ok')
  end
end

print('UE API pre-flight self-test')
print('Cheat Engine: ' .. ceVersion())
print('')
for i = 1, #needed do
  local name = needed[i]
  line(name, shown[status[name]] or 'unknown')
end
line('control: unknown names raise', control and 'ok' or 'NOT CONFIRMED')
print('')
verdict('UEInfoScanner guard', needs.scanner)
verdict('UEInfoStructureDissect guard', needs.dissect)
if not control then
  print('  note: the control failed, so the member rows rest on nil answers rather than the object refusing unknown names')
end
print('  note: DoNotAutoExpand is set best-effort by UEInfoStructureDissect.LUA and is not checked: it is a property, and a build that accepts any property name cannot confirm it')
