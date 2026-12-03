<#
  End-to-end checks for scan-mcc.ps1 with no game and no real Cheat Engine.

  Every case builds a sandbox under %TEMP%. A copy of Windows PowerShell stands in
  for the game: its command line carries `-no-eac` (or not) and it just sleeps. A
  .cmd stub stands in for cheatengine-x86_64.exe: it reads the capture path out of
  the configured driver and writes the attach log and a capture, the way the Lua
  files would. The runner's -OutDir is inside the sandbox too, so nothing outside
  it is written and no real Cheat Engine is started.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File tests/autorun/scan-mcc.tests.ps1
    ... -Keep     leave the sandbox behind and print its path
    ... -Runner <path>  judge another copy of the runner, for a deliberate fault
    ... -Emit <path>    write the assertions and whether each ran, as JSON

  The run ends with an audit of this file: every assertion written here has to have run in
  some case, or it is an assertion the totals cannot fail on. The four assertions about the
  antivirus warning are declared machine-dependent instead, since they depend on a service
  that is either live or not on the machine running this.
#>
param([switch]$Keep, [string]$Runner, [string]$Emit)

$ErrorActionPreference = 'Stop'

$here   = $PSScriptRoot
$runner = if ($Runner) { (Resolve-Path -LiteralPath $Runner).Path } else { Join-Path $here 'scan-mcc.ps1' }
if (-not (Test-Path -LiteralPath $runner)) { Write-Host "MISSING: $runner"; exit 2 }

$script:pass = 0
$script:fail = 0
$script:tracked = New-Object System.Collections.ArrayList
# Which assertions actually ran, by name, so the audit at the end can tell a written
# assertion that no case reaches from one this machine happens to skip.
$script:sites = @{}

function Check {
  param([string]$Name, [bool]$Ok, [string]$Detail)
  $script:sites[$Name] = if ($script:sites.ContainsKey($Name)) { $script:sites[$Name] + 1 } else { 1 }
  if ($Ok) { $script:pass++; Write-Host ("ok   " + $Name) }
  else { $script:fail++; Write-Host ("FAIL " + $Name); if ($Detail) { Write-Host ("     " + $Detail) } }
}

function Start-StandIn {
  param([string]$Exe, [switch]$AntiCheatDisabled)
  $arg = '-NoProfile -Command "Start-Sleep -Seconds 120'
  if ($AntiCheatDisabled) { $arg = $arg + ' # -no-eac' }
  $arg = $arg + '"'
  $p = Start-Process -FilePath $Exe -ArgumentList $arg -PassThru
  [void]$script:tracked.Add($p.Id)
  return $p.Id
}

function Stop-Tracked {
  foreach ($procId in $script:tracked) { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue }
  $script:tracked.Clear()
}

function Get-VersionTag {
  param([string]$Path)
  $version = (Get-Item -LiteralPath $Path).VersionInfo.FileVersion
  $m = [regex]::Match([string]$version, '^\d+(?:\.\d+)+')
  if ($m.Success) { return $m.Value }
  return 'unknown'
}

function Invoke-Runner {
  param([string[]]$Arguments)
  $text = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runner @Arguments 2>&1 | Out-String)
  return [pscustomobject]@{ Output = $text; Code = $LASTEXITCODE }
}

function Get-RecordValue {
  param([string]$Path, [string]$Key)
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  $hit = Select-String -LiteralPath $Path -Pattern ('^' + [regex]::Escape($Key) + ':\s*(.*)$') | Select-Object -First 1
  if ($hit) { return $hit.Matches[0].Groups[1].Value.Trim() }
  return $null
}

# A .cmd named cheatengine-x86_64.exe, beside the autorun folder the runner installs into.
function New-StubCheatEngine {
  param([string]$Name, [string]$Mode, [string]$OutDir)   # done | attachfailed
  $dir = Join-Path $sandbox $Name
  New-Item -ItemType Directory -Force -Path (Join-Path $dir 'autorun') | Out-Null
  $stub = @'
param([string]$Mode, [string]$OutDir)
$cfg = Join-Path $OutDir 'preflight_driver.configured.lua'
if (-not (Test-Path -LiteralPath $cfg)) { Start-Sleep -Seconds 10; exit 1 }
$log = (Select-String -LiteralPath $cfg -Pattern "local LOG\s+=\s+'([^']+)'").Matches[0].Groups[1].Value -replace '/', '\'
$attach = Join-Path $OutDir 'run-attach.txt'
if ($Mode -eq 'attachfailed') {
  Set-Content -LiteralPath $attach -Value @('target=stand-in','pid=nil','openProcess ok=False opened=False') -Encoding ASCII
} elseif ($Mode -eq 'nothing') {
  # Attaches fine but never writes a capture: the runner has to time out.
  Set-Content -LiteralPath $attach -Value @('target=stand-in','pid=4242','openProcess ok=True opened=True','opened process id=4242') -Encoding ASCII
} elseif ($Mode -eq 'reallog') {
  # Writes a committed capture as its own, so the run's judgement of it can pass.
  Set-Content -LiteralPath $attach -Value @('target=stand-in','pid=4242','openProcess ok=True opened=True','opened process id=4242') -Encoding ASCII
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'real.log') -Destination $log -Force
} elseif ($Mode -eq 'blocklog') {
  # Writes a capture the test cut out of the doc: the shape another build produces, with every
  # section the verifier needs and none of the numbers 5.4.1 quotes.
  Set-Content -LiteralPath $attach -Value @('target=stand-in','pid=4242','openProcess ok=True opened=True','opened process id=4242') -Encoding ASCII
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'other-build.log') -Destination $log -Force
} else {
  # Delete the runner's autorun backup before the run can finish, so the restore that
  # follows has nothing to put back. Done first: no race with the runner's kill.
  if ($Mode -eq 'deletebackup') {
    Get-ChildItem -LiteralPath $OutDir -Filter 'autorun-backup-*.lua' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  }
  Set-Content -LiteralPath $attach -Value @('target=stand-in','pid=4242','openProcess ok=True opened=True','opened process id=4242') -Encoding ASCII
  Set-Content -LiteralPath $log -Value @('ce=STUB','done') -Encoding ASCII
}
Start-Sleep -Seconds 30
'@
  $stubPath = Join-Path $dir 'stub.ps1'
  Set-Content -LiteralPath $stubPath -Value $stub -Encoding ASCII
  $cmd = Join-Path $dir 'cheatengine-x86_64.cmd'
  $lines = @(
    '@echo off',
    ('powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stub.ps1" -Mode ' + $Mode + ' -OutDir "' + $OutDir + '"')
  )
  Set-Content -LiteralPath $cmd -Value ($lines -join "`r`n") -Encoding ASCII
  return [pscustomobject]@{
    Dir     = $dir
    Exe     = $cmd
    Autorun = (Join-Path $dir 'autorun\zz_run_on_game.lua')
  }
}

$sandbox = Join-Path ([System.IO.Path]::GetTempPath()) ('ue-preflight-selftest-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $sandbox | Out-Null
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$targetName = 'MCC-Test-Shipping.exe'
$target = Join-Path $sandbox $targetName
Copy-Item -LiteralPath $ps -Destination $target
$targetTag = Get-VersionTag -Path $target
$service = Get-Service -Name 'EasyAntiCheat*' -ErrorAction SilentlyContinue | Select-Object -First 1
$serviceLive = [bool]($service -and $service.Status -ne 'Stopped')
Write-Host ("sandbox: " + $sandbox)
Write-Host ("EAC service on this machine: " + $(if ($service) { "$($service.Name) = $($service.Status)" } else { 'not installed' }))

try {
  # --- 1. wait, warning, capture naming, autorun restore ----------------------
  $out1 = Join-Path $sandbox 'out1'
  $ce1 = New-StubCheatEngine -Name 'ce1' -Mode 'done' -OutDir $out1
  $sentinel = '-- sentinel: this file was here before the run'
  Set-Content -LiteralPath $ce1.Autorun -Value $sentinel -Encoding ASCII
  # A Cheat Engine the user might have open, which the runner must not touch. ping.exe is
  # used rather than a renamed powershell.exe: the latter was closed by something on this
  # machine between runs, which made the assertion below flaky.
  $decoy = Join-Path $sandbox 'cheatengine-x86_64.exe'
  Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\ping.exe') -Destination $decoy
  $decoyProc = Start-Process -FilePath $decoy -ArgumentList '-n', '120', '127.0.0.1' -PassThru -WindowStyle Hidden
  [void]$script:tracked.Add($decoyProc.Id)
  $decoyId = $decoyProc.Id
  Start-Sleep -Seconds 2
  Check 'decoy Cheat Engine is up before the run' ([bool](Get-Process -Id $decoyId -ErrorAction SilentlyContinue)) "pid=$decoyId"

  $job = Start-Job -ScriptBlock {
    param($exe)
    Start-Sleep -Seconds 4
    $p = Start-Process -FilePath $exe -ArgumentList '-NoProfile -Command "Start-Sleep -Seconds 120 # -no-eac"' -PassThru
    $p.Id
  } -ArgumentList $target
  $r1 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce1.Exe, '-OutDir', $out1, '-Force', '-Wait', '30')
  $standInId = Receive-Job -Wait -Job $job
  if ($standInId) { [void]$script:tracked.Add([int]$standInId) }

  Check 'wait: exit 0 once the target appears' ($r1.Code -eq 0) "exit=$($r1.Code)"
  Check 'wait: reports when it appeared' ($r1.Output -match 'appeared after \d+s') ''
  $capture1 = Join-Path $out1 ("run-capture-unknown-$targetTag.txt")
  Check 'capture named after both builds' (Test-Path -LiteralPath $capture1) ((Get-ChildItem -LiteralPath $out1 | ForEach-Object { $_.Name }) -join ', ')
  Check 'capture has the stub output' ((Test-Path -LiteralPath $capture1) -and ((Get-Content -LiteralPath $capture1 -Raw) -match 'done')) ''
  Check 'run.txt records exit 0' ((Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'exit code') -eq '0') (Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'exit code')
  Check 'run.txt records the target pid' ((Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'target pid') -eq "$standInId") (Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'target pid')
  Check 'run.txt records the target command line' ($null -ne (Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'target command line')) ''
  $hashes1 = Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'script hashes'
  Check 'run.txt records the hashes of the driver and its scripts' (($hashes1 -match 'preflight_driver\.lua') -and ($hashes1 -match 'UEInfoScanner\.LUA') -and ($hashes1 -match 'UEInfoStructureDissect\.LUA') -and ($hashes1 -match 'UEAPIPreflightSelfTest\.LUA')) $hashes1
  # Which prose the verdicts were taken against: the record names the file and hashes it.
  $docPath = Join-Path (Split-Path -Parent (Split-Path -Parent $here)) 'PREFLIGHT_VERIFY.md'
  $docWanted = ((Get-FileHash -LiteralPath $docPath -Algorithm SHA256).Hash.ToLower() + '  PREFLIGHT_VERIFY.md')
  $docRecorded = Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'doc sha256'
  Check 'run.txt records the prose hash beside the script hashes' ($docRecorded -eq $docWanted) $docRecorded
  # The stub capture is only the word done, so the verifier must refuse it; what matters here is
  # that the run judged its own capture and said so, not that a stub looks like a real one.
  $verdict1 = Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'capture verdict'
  Check 'run.txt records a capture verdict' ($verdict1 -like 'fail:*') $verdict1
  Check 'the run reports the verdict it recorded' (($r1.Output -match 'capture verdict: FAIL') -and ($r1.Output -match 'the capture has every required section')) ''
  if ($serviceLive) {
    Check 'warning: possible false allow printed on a pass' ($r1.Output -match 'WARNING: possible false allow') ''
    Check 'warning: the machine-wide note is not repeated' (-not ($r1.Output -match 'note: ')) ''
    Check 'warning: run.txt records the false allow' ((Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'EasyAntiCheat warning') -like 'possible false allow*') (Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'EasyAntiCheat warning')
  } else {
    Check 'warning: none recorded when no EAC service is live' ((Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'EasyAntiCheat warning') -eq 'none') (Get-RecordValue -Path (Join-Path $out1 'run.txt') -Key 'EasyAntiCheat warning')
  }
  Check 'autorun: the displaced file is back, byte for byte' ((Get-Content -LiteralPath $ce1.Autorun -Raw).TrimEnd() -eq $sentinel) (Get-Content -LiteralPath $ce1.Autorun -Raw)
  $backups = @(Get-ChildItem -LiteralPath $out1 -Filter 'autorun-backup-*.lua' -ErrorAction SilentlyContinue)
  Check 'autorun: the backup is kept in the run folder' (($backups.Count -eq 1) -and ((Get-Content -LiteralPath $backups[0].FullName -Raw).TrimEnd() -eq $sentinel)) ''
  $killedId = $null
  if ($r1.Output -match 'stopped Cheat Engine pid (\d+)') { $killedId = [int]$matches[1] }
  Check 'stops the Cheat Engine it started' ($killedId -and -not (Get-Process -Id $killedId -ErrorAction SilentlyContinue)) "pid=$killedId"
  Check 'leaves another Cheat Engine alone' ([bool](Get-Process -Id $decoyId -ErrorAction SilentlyContinue)) "decoy pid=$decoyId"

  # Later cases look the target up by name, so nothing from this case may still be running.
  Stop-Process -Id $standInId -Force -ErrorAction SilentlyContinue
  Stop-Process -Id $decoyId -Force -ErrorAction SilentlyContinue
  $script:tracked.Clear()
  Start-Sleep -Seconds 1

  # --- 2. wait timeout --------------------------------------------------------
  $out2 = Join-Path $sandbox 'out2'
  $ce2 = New-StubCheatEngine -Name 'ce2' -Mode 'done' -OutDir $out2
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $r2 = Invoke-Runner -Arguments @('-Target', 'MCC-Absent.exe', '-CheatEngine', $ce2.Exe, '-OutDir', $out2, '-Wait', '4')
  $watch.Stop()
  Check 'wait timeout: exit 2' ($r2.Code -eq 2) "exit=$($r2.Code)"
  Check 'wait timeout: waited about as long as asked' (($watch.Elapsed.TotalSeconds -ge 4) -and ($watch.Elapsed.TotalSeconds -lt 25)) ("{0:N1}s" -f $watch.Elapsed.TotalSeconds)
  Check 'wait timeout: says nothing appeared' ($r2.Output -match 'nothing appeared in 4 s') ''
  Check 'wait timeout: run.txt records exit 2' ((Get-RecordValue -Path (Join-Path $out2 'run.txt') -Key 'exit code') -eq '2') ''
  Check 'wait timeout: no autorun copy installed' (-not (Test-Path -LiteralPath $ce2.Autorun)) ''
  Check 'wait timeout: no capture written' (-not (Get-ChildItem -LiteralPath $out2 -Filter 'run-capture-*.txt' -ErrorAction SilentlyContinue)) ''

  # --- 3. refusal without -no-eac --------------------------------------------
  $out3 = Join-Path $sandbox 'out3'
  $ce3 = New-StubCheatEngine -Name 'ce3' -Mode 'done' -OutDir $out3
  Check 'refusal case starts with no stand-in running' (@(Get-Process -Name 'MCC-Test-Shipping' -ErrorAction SilentlyContinue).Count -eq 0) ''
  $plainId = Start-StandIn -Exe $target
  Start-Sleep -Seconds 3
  $r3 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce3.Exe, '-OutDir', $out3)
  Check 'refusal: exit 3 without -no-eac' ($r3.Code -eq 3) "exit=$($r3.Code)"
  Check 'refusal: says why' ($r3.Output -match 'REFUSING') ''
  Check 'refusal: run.txt records exit 3' ((Get-RecordValue -Path (Join-Path $out3 'run.txt') -Key 'exit code') -eq '3') ''
  Check 'refusal: module list was read, no EAC module' ((Get-RecordValue -Path (Join-Path $out3 'run.txt') -Key 'EasyAntiCheat loaded') -eq 'no') (Get-RecordValue -Path (Join-Path $out3 'run.txt') -Key 'EasyAntiCheat loaded')
  Check 'refusal: warning not evaluated' ((Get-RecordValue -Path (Join-Path $out3 'run.txt') -Key 'EasyAntiCheat warning') -like 'not evaluated*') ''
  Check 'refusal: no autorun copy installed' (-not (Test-Path -LiteralPath $ce3.Autorun)) ''
  Stop-Process -Id $plainId -Force -ErrorAction SilentlyContinue

  # --- 4. attach failure, and the copy this run installed is removed ---------
  $out4 = Join-Path $sandbox 'out4'
  $ce4 = New-StubCheatEngine -Name 'ce4' -Mode 'attachfailed' -OutDir $out4
  $aiId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $r4 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce4.Exe, '-OutDir', $out4)
  Check 'attach failure: exit 6' ($r4.Code -eq 6) "exit=$($r4.Code)"
  Check 'attach failure: capture unfinished' ($r4.Output -match 'capture finished=False') ''
  Check 'attach failure: run.txt records exit 6' ((Get-RecordValue -Path (Join-Path $out4 'run.txt') -Key 'exit code') -eq '6') ''
  Check 'attach failure: no capture written' (-not (Get-ChildItem -LiteralPath $out4 -Filter 'run-capture-*.txt' -ErrorAction SilentlyContinue)) ''
  Check 'autorun: the copy this run installed is removed' (-not (Test-Path -LiteralPath $ce4.Autorun)) ''
  Check 'autorun: no backup made when there was nothing to displace' (-not (Get-ChildItem -LiteralPath $out4 -Filter 'autorun-backup-*.lua' -ErrorAction SilentlyContinue)) ''
  Stop-Process -Id $aiId -Force -ErrorAction SilentlyContinue

  # --- 5. failed restore: a lost autorun file outranks a finished capture -----
  $out5 = Join-Path $sandbox 'out5'
  $ce5 = New-StubCheatEngine -Name 'ce5' -Mode 'deletebackup' -OutDir $out5
  Set-Content -LiteralPath $ce5.Autorun -Value $sentinel -Encoding ASCII
  $lostId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $r5 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce5.Exe, '-OutDir', $out5, '-Force')
  Check 'failed restore: exit 7' ($r5.Code -eq 7) "exit=$($r5.Code)"
  Check 'failed restore: capture did finish, so this is not an ordinary failure' ($r5.Output -match 'capture finished=True') ''
  Check 'failed restore: banner printed' ($r5.Output -match 'AUTORUN FILE LEFT CHANGED') ''
  Check 'failed restore: says the backup is gone' ($r5.Output -match 'NOT RESTORED') ''
  Check 'failed restore: run.txt records exit 7' ((Get-RecordValue -Path (Join-Path $out5 'run.txt') -Key 'exit code') -eq '7') (Get-RecordValue -Path (Join-Path $out5 'run.txt') -Key 'exit code')
  Check 'failed restore: the displaced contents really are gone' ((Get-Content -LiteralPath $ce5.Autorun -Raw).TrimEnd() -ne $sentinel) ''
  Stop-Process -Id $lostId -Force -ErrorAction SilentlyContinue

  # --- 6. failed restore where the copy itself throws -------------------------
  # The backup is intact, but the destination is held open exclusively by a process the
  # runner does not own, so Copy-Item fails with a real exception instead of a missing file.
  $out6 = Join-Path $sandbox 'out6'
  $ce6 = New-StubCheatEngine -Name 'ce6' -Mode 'done' -OutDir $out6
  Set-Content -LiteralPath $ce6.Autorun -Value $sentinel -Encoding ASCII
  $lockJob = Start-Job -ScriptBlock {
    param($path)
    $deadline = (Get-Date).AddSeconds(40)
    while ((Get-Date) -lt $deadline) {
      try {
        $text = ''
        if (Test-Path -LiteralPath $path) {
          $reader = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
          $text = (New-Object IO.StreamReader($reader)).ReadToEnd()
          $reader.Close()
        }
        # wait until the runner's copy has replaced the sentinel, then hold it exclusively
        if ($text -match 'local TARGET =') {
          Start-Sleep -Milliseconds 300
          $handle = [IO.File]::Open($path, 'Open', 'ReadWrite', 'None')
          Start-Sleep -Seconds 90
          $handle.Close()
          return 'held'
        }
      } catch { }
      Start-Sleep -Milliseconds 100
    }
    return 'never held'
  } -ArgumentList $ce6.Autorun
  $heldId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $r6 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce6.Exe, '-OutDir', $out6, '-Force')
  Stop-Job -Job $lockJob -ErrorAction SilentlyContinue
  Remove-Job -Job $lockJob -Force -ErrorAction SilentlyContinue
  Check 'copy failure: exit 7' ($r6.Code -eq 7) "exit=$($r6.Code)"
  Check 'copy failure: banner printed' ($r6.Output -match 'AUTORUN FILE LEFT CHANGED') ''
  Check 'copy failure: NOT RESTORED came from an exception, not a missing backup' (($r6.Output -match 'NOT RESTORED: .+') -and -not ($r6.Output -match 'the backup is gone')) ''
  Check 'copy failure: the backup was still there' ($null -ne (Get-ChildItem -LiteralPath $out6 -Filter 'autorun-backup-*.lua' -ErrorAction SilentlyContinue)) ''
  Check 'copy failure: run.txt records exit 7' ((Get-RecordValue -Path (Join-Path $out6 'run.txt') -Key 'exit code') -eq '7') (Get-RecordValue -Path (Join-Path $out6 'run.txt') -Key 'exit code')
  Check 'copy failure: the sentinel was not put back' ((Get-Content -LiteralPath $ce6.Autorun -Raw).TrimEnd() -ne $sentinel) ''
  Stop-Process -Id $heldId -Force -ErrorAction SilentlyContinue

  # --- 7. capture never arrives: -Timeout bounds the wait --------------------
  $out7 = Join-Path $sandbox 'out7'
  $ce7 = New-StubCheatEngine -Name 'ce7' -Mode 'nothing' -OutDir $out7
  $slowId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $watch7 = [Diagnostics.Stopwatch]::StartNew()
  $r7 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce7.Exe, '-OutDir', $out7, '-Timeout', '5')
  $watch7.Stop()
  Check 'timeout: exit 6' ($r7.Code -eq 6) "exit=$($r7.Code)"
  Check 'timeout: says how long it would wait' ($r7.Output -match 'waiting up to 5 s') ''
  Check 'timeout: -Timeout bounds the wait, not 600 s' (($watch7.Elapsed.TotalSeconds -ge 5) -and ($watch7.Elapsed.TotalSeconds -lt 30)) ("{0:N1}s" -f $watch7.Elapsed.TotalSeconds)
  Check 'timeout: capture unfinished' ($r7.Output -match 'capture finished=False') ''
  Check 'timeout: run.txt records exit 6' ((Get-RecordValue -Path (Join-Path $out7 'run.txt') -Key 'exit code') -eq '6') (Get-RecordValue -Path (Join-Path $out7 'run.txt') -Key 'exit code')
  Check 'timeout: no capture written' (-not (Get-ChildItem -LiteralPath $out7 -Filter 'run-capture-*.txt' -ErrorAction SilentlyContinue)) ''
  Check 'timeout: the verdict says there was nothing to judge' ((Get-RecordValue -Path (Join-Path $out7 'run.txt') -Key 'capture verdict') -eq 'not judged (no capture finished)') (Get-RecordValue -Path (Join-Path $out7 'run.txt') -Key 'capture verdict')
  Check 'timeout: the copy this run installed is removed' (-not (Test-Path -LiteralPath $ce7.Autorun)) ''
  Stop-Process -Id $slowId -Force -ErrorAction SilentlyContinue

  # --- 8. no Cheat Engine found --------------------------------------------
  $out8 = Join-Path $sandbox 'out8'
  $ghost = Join-Path $sandbox 'not-installed\cheatengine-x86_64.exe'
  $noCeId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 2
  $r8 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ghost, '-OutDir', $out8)
  Check 'no cheat engine: exit 4' ($r8.Code -eq 4) "exit=$($r8.Code)"
  Check 'no cheat engine: says how to point at one' ($r8.Output -match 'Cheat Engine not found: install it, or pass -CheatEngine') ''
  Check 'no cheat engine: run.txt records exit 4' ((Get-RecordValue -Path (Join-Path $out8 'run.txt') -Key 'exit code') -eq '4') (Get-RecordValue -Path (Join-Path $out8 'run.txt') -Key 'exit code')
  Check 'no cheat engine: no capture written' (-not (Get-ChildItem -LiteralPath $out8 -Filter 'run-capture-*.txt' -ErrorAction SilentlyContinue)) ''
  Stop-Process -Id $noCeId -Force -ErrorAction SilentlyContinue

  # --- 9. Cheat Engine found, but no autorun folder beside it ---------------
  # ping.exe stands in for the binary: the runner stops before launching it, so what the file
  # does never matters, only that it exists in a directory with no autorun in it.
  $out9 = Join-Path $sandbox 'out9'
  $bare = Join-Path $sandbox 'ce-bare'
  New-Item -ItemType Directory -Force -Path $bare | Out-Null
  Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\ping.exe') -Destination (Join-Path $bare 'cheatengine-x86_64.exe')
  $noDirId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 2
  $r9 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', (Join-Path $bare 'cheatengine-x86_64.exe'), '-OutDir', $out9)
  Check 'no autorun folder: exit 4' ($r9.Code -eq 4) "exit=$($r9.Code)"
  Check 'no autorun folder: names the folder it wants' ($r9.Output -match 'MISSING autorun folder: .*ce-bare\\autorun') ''
  Check 'no autorun folder: run.txt records exit 4' ((Get-RecordValue -Path (Join-Path $out9 'run.txt') -Key 'exit code') -eq '4') (Get-RecordValue -Path (Join-Path $out9 'run.txt') -Key 'exit code')
  Check 'no autorun folder: no capture written' (-not (Get-ChildItem -LiteralPath $out9 -Filter 'run-capture-*.txt' -ErrorAction SilentlyContinue)) ''
  Stop-Process -Id $noDirId -Force -ErrorAction SilentlyContinue

  # --- 10. an autorun file is already there and -Force was not given ---------
  $out10 = Join-Path $sandbox 'out10'
  $ce10 = New-StubCheatEngine -Name 'ce10' -Mode 'done' -OutDir $out10
  Set-Content -LiteralPath $ce10.Autorun -Value $sentinel -Encoding ASCII
  $leftId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 2
  $r10 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce10.Exe, '-OutDir', $out10)
  Check 'autorun already present: exit 5' ($r10.Code -eq 5) "exit=$($r10.Code)"
  Check 'autorun already present: asks for -Force' ($r10.Output -match 'already exists \(another run, or a leftover copy\)\. Re-run with -Force') ''
  Check 'autorun already present: run.txt records exit 5' ((Get-RecordValue -Path (Join-Path $out10 'run.txt') -Key 'exit code') -eq '5') (Get-RecordValue -Path (Join-Path $out10 'run.txt') -Key 'exit code')
  Check 'autorun already present: the file is left exactly as it was' ((Get-Content -LiteralPath $ce10.Autorun -Raw).TrimEnd() -eq $sentinel) ((Get-Content -LiteralPath $ce10.Autorun -Raw).TrimEnd())
  Check 'autorun already present: no capture written' (-not (Get-ChildItem -LiteralPath $out10 -Filter 'run-capture-*.txt' -ErrorAction SilentlyContinue)) ''
  Stop-Process -Id $leftId -Force -ErrorAction SilentlyContinue

  # --- 11. a capture the verifier accepts -----------------------------------
  # The stub writes the committed 7.7 log as its capture, so the run judges the same kind of
  # output a real run produces; the verdict it records has to be a pass.
  $out11 = Join-Path $sandbox 'out11'
  $ce11 = New-StubCheatEngine -Name 'ce11' -Mode 'reallog' -OutDir $out11
  $logs = Join-Path (Split-Path -Parent (Split-Path -Parent $here)) 'logs'
  Copy-Item -LiteralPath (Join-Path $logs '7.7.0.10621-2026-12-02.log') -Destination (Join-Path $ce11.Dir 'real.log')
  $goodId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $r11 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce11.Exe, '-OutDir', $out11, '-Wait', '30')
  Check 'verdict: exit 0 on a finished run' ($r11.Code -eq 0) "exit=$($r11.Code)"
  $verdict11 = Get-RecordValue -Path (Join-Path $out11 'run.txt') -Key 'capture verdict'
  Check 'verdict: run.txt records a pass' ($verdict11 -like 'pass (*checks)') $verdict11
  Check 'verdict: the run reports the pass' ($r11.Output -match 'capture verdict: pass \(\d+ checks\)') ''
  $capture11 = Join-Path $out11 ("run-capture-unknown-$targetTag.txt")
  Check 'verdict: the capture it judged is the committed log' ((Test-Path -LiteralPath $capture11) -and ((Get-Content -LiteralPath $capture11 -Raw) -match '_VERSION=Lua') -and ((Get-Content -LiteralPath $capture11 -Raw) -match '\bdone\b')) ''
  $claims11 = Get-RecordValue -Path (Join-Path $out11 'run.txt') -Key 'claims verdict'
  Check 'verdict: the claims are judged and recorded apart' ($claims11 -like 'pass (*checks)') $claims11
  Check 'verdict: the run reports the claims pass' ($r11.Output -match 'claims verdict: pass \(\d+ checks\)') ''
  Stop-Process -Id $goodId -Force -ErrorAction SilentlyContinue

  # --- 12. no node and no bun: the capture is recorded as unjudged, and said out loud ----
  # PATH is narrowed for the child only, to the one folder holding powershell.exe: the run has
  # to get all the way to the verdict with nothing to run the verifier with.
  $out12 = Join-Path $sandbox 'out12'
  $ce12 = New-StubCheatEngine -Name 'ce12' -Mode 'reallog' -OutDir $out12
  Copy-Item -LiteralPath (Join-Path $logs '7.7.0.10621-2026-12-02.log') -Destination (Join-Path $ce12.Dir 'real.log')
  $bareId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $savedPath = $env:PATH
  $env:PATH = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0'
  try { $r12 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce12.Exe, '-OutDir', $out12, '-Wait', '30') }
  finally { $env:PATH = $savedPath }
  Check 'no node or bun: exit 0, the run itself is unaffected' ($r12.Code -eq 0) "exit=$($r12.Code)"
  Check 'no node or bun: run.txt records the capture as unjudged' ((Get-RecordValue -Path (Join-Path $out12 'run.txt') -Key 'capture verdict') -eq 'not checked (no node or bun on PATH)') (Get-RecordValue -Path (Join-Path $out12 'run.txt') -Key 'capture verdict')
  Check 'no node or bun: it is printed, not left silent' ($r12.Output -match 'capture verdict: not checked \(no node or bun on PATH\)') ''
  Check 'no node or bun: the capture is still written' (Test-Path -LiteralPath (Join-Path $out12 ("run-capture-unknown-$targetTag.txt"))) ''
  Check 'no node or bun: the claims are recorded as unjudged too' ((Get-RecordValue -Path (Join-Path $out12 'run.txt') -Key 'claims verdict') -eq 'not checked (no node or bun on PATH)') (Get-RecordValue -Path (Join-Path $out12 'run.txt') -Key 'claims verdict')
  Check 'no node or bun: the claims line is printed too' ($r12.Output -match 'claims verdict: not checked \(no node or bun on PATH\)') ''
  Stop-Process -Id $bareId -Force -ErrorAction SilentlyContinue

  # --- 13. the verifier itself is missing -----------------------------------
  # A copy of the runner in a fake repo whose tests/ holds no verify-capture.js: the real one
  # the other cases need is never moved, and its hash is checked before and after.
  $realVerifier = Join-Path (Split-Path -Parent $here) 'verify-capture.js'
  $realHash = (Get-FileHash -LiteralPath $realVerifier -Algorithm SHA256).Hash
  $fakeRoot = Join-Path $sandbox 'fake-repo'
  $fakeHere = Join-Path $fakeRoot 'tests\autorun'
  New-Item -ItemType Directory -Force -Path $fakeHere | Out-Null
  foreach ($f in @('scan-mcc.ps1', 'run_on_game.lua', 'preflight_driver.lua')) {
    Copy-Item -LiteralPath (Join-Path $here $f) -Destination (Join-Path $fakeHere $f)
  }
  $repoRoot = Split-Path -Parent (Split-Path -Parent $here)
  foreach ($f in @('UEInfoScanner.LUA', 'UEAPIPreflightSelfTest.LUA', 'UEInfoStructureDissect.LUA')) {
    Copy-Item -LiteralPath (Join-Path $repoRoot $f) -Destination (Join-Path $fakeRoot $f)
  }
  Check 'verifier missing: the fake repo really has no verifier' (-not (Test-Path -LiteralPath (Join-Path $fakeRoot 'tests\verify-capture.js'))) ''
  $out13 = Join-Path $sandbox 'out13'
  $ce13 = New-StubCheatEngine -Name 'ce13' -Mode 'reallog' -OutDir $out13
  Copy-Item -LiteralPath (Join-Path $logs '7.7.0.10621-2026-12-02.log') -Destination (Join-Path $ce13.Dir 'real.log')
  $orphanId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $text13 = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $fakeHere 'scan-mcc.ps1') -Target $targetName -CheatEngine $ce13.Exe -OutDir $out13 -Wait 30 2>&1 | Out-String)
  $code13 = $LASTEXITCODE
  Check 'verifier missing: exit 0, the run itself is unaffected' ($code13 -eq 0) "exit=$code13"
  Check 'verifier missing: run.txt records the capture as unjudged' ((Get-RecordValue -Path (Join-Path $out13 'run.txt') -Key 'capture verdict') -eq 'not checked (tests/verify-capture.js is missing)') (Get-RecordValue -Path (Join-Path $out13 'run.txt') -Key 'capture verdict')
  Check 'verifier missing: it is printed, not left silent' ($text13 -match 'capture verdict: not checked \(tests/verify-capture\.js is missing\)') ''
    Check 'verifier missing: the real verifier is untouched' ((Get-FileHash -LiteralPath $realVerifier -Algorithm SHA256).Hash -eq $realHash) ''
  Check 'verifier missing: the claims are unjudged too' ((Get-RecordValue -Path (Join-Path $out13 'run.txt') -Key 'claims verdict') -eq 'not checked (tests/verify-capture.js is missing)') (Get-RecordValue -Path (Join-Path $out13 'run.txt') -Key 'claims verdict')
  Check 'verifier missing: the claims line is printed too' ($text13 -match 'claims verdict: not checked \(tests/verify-capture\.js is missing\)') ''
  Stop-Process -Id $orphanId -Force -ErrorAction SilentlyContinue

  # --- 14. a capture from another build: sections pass, claims fail ---------
  # The 5.5 block cut out of the doc has the shape a 7.5 run produces: every section the verifier
  # goes looking for, and none of the numbers 5.4.1 quotes. Such a capture must not fail the run,
  # which is the whole reason the claims are a second line and not part of the first.
  $out14 = Join-Path $sandbox 'out14'
  $ce14 = New-StubCheatEngine -Name 'ce14' -Mode 'blocklog' -OutDir $out14
  $docText = Get-Content -LiteralPath (Join-Path (Split-Path -Parent (Split-Path -Parent $here)) 'PREFLIGHT_VERIFY.md') -Raw
  $block55 = [regex]::Match($docText, '(?s)### 5\.5\b.*?```\r?\n(.*?)```').Groups[1].Value
  Check 'other build: the doc yields a 5.5-shaped capture' (($block55 -match '_VERSION=Lua') -and ($block55 -match '(?m)^done\s*$')) ''
  Set-Content -LiteralPath (Join-Path $ce14.Dir 'other-build.log') -Value $block55 -Encoding ASCII
  $otherId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $r14 = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce14.Exe, '-OutDir', $out14, '-Wait', '30')
  Check 'other build: exit 0, the claims do not fail the run' ($r14.Code -eq 0) "exit=$($r14.Code)"
  $verdict14 = Get-RecordValue -Path (Join-Path $out14 'run.txt') -Key 'capture verdict'
  Check 'other build: the capture verdict still passes' ($verdict14 -like 'pass (*checks)') $verdict14
  $claims14 = Get-RecordValue -Path (Join-Path $out14 'run.txt') -Key 'claims verdict'
  Check 'other build: the claims verdict fails' ($claims14 -like 'fail:*') $claims14
  Check 'other build: the record keeps the count and the first failures' (($claims14 -match '^fail: \d+ checks failed: ') -and ($claims14 -match '\(and \d+ more\)$') -and ($claims14.Length -lt 300)) $claims14
  Check 'other build: the console still lists every failure' ($r14.Output -match '  FAIL 5\.4\.1: 3 present rows') ''
  Check 'other build: both lines are printed' (($r14.Output -match 'capture verdict: pass \(\d+ checks\)') -and ($r14.Output -match 'claims verdict: FAIL')) ''
  Stop-Process -Id $otherId -Force -ErrorAction SilentlyContinue

  # --- 15. recovery from a run that died before restoring ---------------------
  # The displaced case: Cheat Engine's folder holds this tool's file and only the run folder's backup
  # has what was there. -Recover is the way back, and it must need neither the game nor a run.
  $out15 = Join-Path $sandbox 'out15'
  New-Item -ItemType Directory -Force -Path $out15 | Out-Null
  $ce15 = New-StubCheatEngine -Name 'ce15' -Mode 'done' -OutDir $out15
  $sentinel15 = '-- sentinel: the autorun file this machine had before the interrupted run'
  Set-Content -LiteralPath $ce15.Autorun -Value $sentinel15 -Encoding ASCII
  $backup15 = Join-Path $out15 'autorun-backup-20260101-000000.lua'
  Copy-Item -LiteralPath $ce15.Autorun -Destination $backup15 -Force
  Set-Content -LiteralPath $ce15.Autorun -Value '-- this run installed this and never put it back' -Encoding ASCII

  # Without -Recover the refusal has to say the file may be a casualty, not just that it exists.
  $casualtyId = Start-StandIn -Exe $target -AntiCheatDisabled
  Start-Sleep -Seconds 3
  $r15a = Invoke-Runner -Arguments @('-Target', $targetName, '-CheatEngine', $ce15.Exe, '-OutDir', $out15, '-Wait', '30')
  Check 'interrupted run: the refusal still exits 5' ($r15a.Code -eq 5) "exit=$($r15a.Code)"
  Check 'interrupted run: it points at -Recover' ($r15a.Output -match 'Re-run with -Recover') $r15a.Output
  Check 'interrupted run: it names the backup that holds the file' ($r15a.Output -match 'autorun-backup-20260101-000000\.lua') $r15a.Output
  Stop-Process -Id $casualtyId -Force -ErrorAction SilentlyContinue

  $r15b = Invoke-Runner -Arguments @('-Recover', '-CheatEngine', $ce15.Exe, '-OutDir', $out15)
  Check 'recover: exit 0' ($r15b.Code -eq 0) "exit=$($r15b.Code)"
  Check 'recover: the displaced file is back, byte for byte' ((Get-Content -LiteralPath $ce15.Autorun -Raw).TrimEnd() -eq $sentinel15) (Get-Content -LiteralPath $ce15.Autorun -Raw)
  Check 'recover: it says where the copy came from' (($r15b.Output -match 'recovered') -and ($r15b.Output -match 'autorun-backup-20260101-000000\.lua')) $r15b.Output
  Check 'recover: no Cheat Engine was started' (-not ($r15b.Output -match 'waiting up to')) ''

  # Doing it again is not an error and changes nothing.
  $r15c = Invoke-Runner -Arguments @('-Recover', '-CheatEngine', $ce15.Exe, '-OutDir', $out15)
  Check 'recover: a second run finds it already in place' (($r15c.Code -eq 0) -and ($r15c.Output -match 'already in place')) $r15c.Output

  # A folder with no backup says so rather than guessing: nothing shows anything was displaced.
  $empty15 = Join-Path $sandbox 'out15-empty'
  New-Item -ItemType Directory -Force -Path $empty15 | Out-Null
  $r15d = Invoke-Runner -Arguments @('-Recover', '-CheatEngine', $ce15.Exe, '-OutDir', $empty15)
  Check 'recover: no backup is nothing to recover, not a failure' (($r15d.Code -eq 0) -and ($r15d.Output -match 'nothing to recover')) $r15d.Output

  # With no Cheat Engine the copy cannot be put back here, but the backup is still nameable: a person
  # has to be able to find it by hand.
  $r15e = Invoke-Runner -Arguments @('-Recover', '-CheatEngine', (Join-Path $sandbox 'nowhere\cheatengine-x86_64.exe'), '-OutDir', $out15)
  Check 'recover: no Cheat Engine exits 4' ($r15e.Code -eq 4) "exit=$($r15e.Code)"
  Check 'recover: no Cheat Engine still names the backup' ($r15e.Output -match 'autorun-backup-20260101-000000\.lua') $r15e.Output
} finally {
  Stop-Tracked
  Get-Job | Remove-Job -Force -ErrorAction SilentlyContinue
  if ($Keep) { Write-Host ("kept: " + $sandbox) }
  else { Remove-Item -LiteralPath $sandbox -Recurse -Force -ErrorAction SilentlyContinue }
}

# --- coverage of this file's own assertions ---------------------------------
# A Check written here that no case reaches is invisible in the totals: it can never pass or
# fail, so the suite says nothing about it. Every written assertion therefore has to have run
# here, unless it is declared machine-dependent below with the reason it could not.
$machineGated = @{
  'warning: possible false allow printed on a pass'      = 'only when an antivirus service is live'
  'warning: the machine-wide note is not repeated'       = 'only when an antivirus service is live'
  'warning: run.txt records the false allow'             = 'only when an antivirus service is live'
  'warning: none recorded when no EAC service is live'   = 'only when no antivirus service is live'
}
$written = @(Select-String -LiteralPath $PSCommandPath -Pattern "^\s*Check '" | ForEach-Object {
  [pscustomobject]@{ Line = $_.LineNumber; Name = ([regex]::Match($_.Line, "Check '([^']+)'")).Groups[1].Value }
})
$writtenNames = @($written | ForEach-Object { $_.Name })
$duplicates = @($writtenNames | Group-Object | Where-Object { $_.Count -gt 1 } | ForEach-Object { $_.Name })
$unreached = @($written | Where-Object {
  -not $_.Name.StartsWith('audit:') -and
  -not $machineGated.ContainsKey($_.Name) -and
  -not $script:sites.ContainsKey($_.Name)
})
Check 'audit: no two assertions share a name' ($duplicates.Count -eq 0) ($duplicates -join ', ')
Check 'audit: every assertion written here ran in some case' ($unreached.Count -eq 0) (($unreached | ForEach-Object { "line $($_.Line): $($_.Name)" }) -join ' | ')
Write-Host ("audit: {0} assertions written, {1} ran, {2} machine-gated" -f $written.Count, $script:sites.Count, $machineGated.Count)
foreach ($name in $machineGated.Keys | Sort-Object) { Write-Host ("       gated: $name ($($machineGated[$name]))") }
if ($Emit) {
  $sites = @($written | ForEach-Object { [pscustomobject]@{ name = $_.Name; line = $_.Line; ran = $script:sites.ContainsKey($_.Name); runs = $(if ($script:sites.ContainsKey($_.Name)) { $script:sites[$_.Name] } else { 0 }) } })
  Set-Content -LiteralPath $Emit -Value (ConvertTo-Json -InputObject ([pscustomobject]@{ passed = $script:pass; failed = $script:fail; sites = $sites }) -Depth 5) -Encoding ASCII
}

Write-Host ""
Write-Host ("passed $script:pass, failed $script:fail")
if ($script:fail -gt 0) { exit 1 }
exit 0
