--MCC auto-activate: attaches to the game and switches on one Address List entry
--Load it with the table that contains the record (Table -> Show Cheat Table Lua Script, then Execute)

-- Specify the target process name
local processName = "MCC-Win64-Shipping.exe"

-- Specify the exact description of your cheat entry in the Address List
local recordDescription = "Multiplier Don't Decrease"

-- Retry cadence and ceiling for the wait: a slow start waits longer instead of activating too early
local pollInterval = 250  --ms between attempts
local maxWait = 60000     --ms before giving up

-- The auto-attach list is persistent Cheat Engine state, so add() would append a duplicate on every
-- script load: only add the entry when it is not already there
local autoAttach = getAutoAttachList()
if autoAttach.indexOf(processName) == -1 then
  autoAttach.add(processName)
end

local waitingPid = 0 --0 when idle, otherwise the process being waited for

-- Polls until the module resolves, then activates. One timer exists at a time: each tick schedules the
-- next one-shot timer and stops as soon as it has an answer (module up, out of attempts, process gone)
local function startWait(pid)
  -- Locate the record by its exact description name, once per open
  local record = getAddressList().getMemoryRecordByDescription(recordDescription)
  if record == nil then
    waitingPid = 0
    print("Auto-activation error: Record '" .. recordDescription .. "' not found.")
    return
  end

  local attemptsLeft = math.ceil(maxWait / pollInterval)

  local function poll()
    if waitingPid ~= pid then
      return --a newer open took over the wait
    end

    if getOpenedProcessID() ~= pid then
      waitingPid = 0
      return --the process was closed while waiting
    end

    -- getAddressSafe returns nil for the module until the open has finished, which is what a record
    -- address relative to the module needs before activation makes sense
    local base = getAddressSafe(processName)
    if base == nil or base == 0 then
      attemptsLeft = attemptsLeft - 1
      if attemptsLeft > 0 then
        createTimer(pollInterval, poll)
        return
      end

      waitingPid = 0
      print("Auto-activation skipped: " .. processName .. " did not resolve within " .. maxWait .. " ms.")
      return
    end

    waitingPid = 0
    record.Active = true
  end

  createTimer(pollInterval, poll)
end

-- Called by Cheat Engine whenever it opens a process. It can fire more than once per open, and before
-- the attachment has finished, so filter the target and let the wait do the activation
function onOpenProcess(processId)
  if processId ~= getProcessIDFromProcessName(processName) then
    return --not the target, e.g. another process opened by hand
  end

  if waitingPid == processId then
    return --a second notification from the same open
  end

  waitingPid = processId
  startWait(processId)
end

--onOpenProcess only fires on an open, so a table loaded after Cheat Engine is already attached to the game
--would never activate: treat the process that is open right now as an open at load time
local currentPid = getOpenedProcessID()
if currentPid ~= nil and currentPid ~= 0 and currentPid == getProcessIDFromProcessName(processName) then
  waitingPid = currentPid
  startWait(currentPid)
end
