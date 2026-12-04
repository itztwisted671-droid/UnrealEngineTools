<#
  One-command run of the preflight driver against a running game.

  Lives in tests/autorun beside the scripts it configures, so the repo root is
  derived from this file's own location at runtime: no path to one machine is
  baked in. Configured copies and the two logs go to a run folder under the
  user's temp directory (override with -OutDir), never into the repo.

  Elevated is recommended: without it the process module list cannot be read
  and the EasyAntiCheat check falls back to the command line alone.

  Usage (from anywhere):
    powershell -NoProfile -ExecutionPolicy Bypass -File tests/autorun/scan-mcc.ps1
    ... -DryRun          configure and print only, writes nothing, launches nothing
    ... -ConfigureOnly   write the configured copies, do not launch Cheat Engine
    ... -Target foo.exe -CheatEngine 'C:\path\to\cheatengine-x86_64.exe'
    ... -Wait 180        wait for the game instead of exiting 2 straight away
    ... -Timeout 120     cap the wait for the capture (default 600 seconds)
    ... -Recover         put back an autorun file an interrupted run left displaced, then exit

  The run ends with two judgements of the capture it produced, both printed and recorded and
  neither changing the exit code: capture verdict (the sections the doc needs, the hashes this run
  used, and the record that ties them together) and claims verdict (how the capture stands against
  the numbers 5.4, 5.4.1 and 5.5 quote). They are separate because a capture from another build can
  have every section and still disagree with those numbers.
#>
param(
  [string]$Target = 'MCC-Win64-Shipping.exe',
  [string]$CheatEngine,
  [string]$OutDir,
  [int]$Wait = 0,
  [int]$Timeout = 600,
  [switch]$DryRun,
  [switch]$ConfigureOnly,
  [switch]$Force,
  [switch]$Recover
)

$ErrorActionPreference = 'Continue'
if ($Wait -lt 0) { $Wait = 0 }
if ($Timeout -lt 1) { $Timeout = 1 }

# --- paths, all derived at runtime -------------------------------------------
$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$repo = Split-Path -Parent (Split-Path -Parent $here)

$wrapSrc = Join-Path $here 'run_on_game.lua'
$drvSrc  = Join-Path $here 'preflight_driver.lua'
foreach ($f in @($wrapSrc, $drvSrc)) {
  if (-not (Test-Path -LiteralPath $f)) {
    Write-Host "MISSING: $f"
    Write-Host "This script must stay in tests/autorun beside the Lua files it configures."
    exit 2
  }
}

if (-not $OutDir) { $OutDir = Join-Path ([System.IO.Path]::GetTempPath()) 'ue-preflight' }
$wrapOut = Join-Path $OutDir 'run_on_game.configured.lua'
$drvOut  = Join-Path $OutDir 'preflight_driver.configured.lua'
$attach  = Join-Path $OutDir 'run-attach.txt'
# The capture is named after the Cheat Engine and game versions once both are
# known (below), so a log names the builds that produced it.

function Find-CheatEngine {
  param([string]$Explicit)
  if ($Explicit) { if (Test-Path -LiteralPath $Explicit) { return (Resolve-Path -LiteralPath $Explicit).Path } else { return $null } }
  $candidates = @()
  if ($env:ProgramFiles)        { $candidates += (Join-Path $env:ProgramFiles 'Cheat Engine\cheatengine-x86_64.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Cheat Engine\cheatengine-x86_64.exe') }
  if ($env:LOCALAPPDATA)        { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Cheat Engine\cheatengine-x86_64.exe') }
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
  $cmd = Get-Command 'cheatengine-x86_64.exe' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

# Stop only the process this script started. Anything else named
# cheatengine-x86_64 belongs to whoever has it open, table and all.
function Stop-ProcessTree {
  param([int]$Id)
  foreach ($c in (Get-CimInstance Win32_Process -Filter "ParentProcessId = $Id" -ErrorAction SilentlyContinue)) {
    Stop-ProcessTree -Id ([int]$c.ProcessId)
  }
  Stop-Process -Id $Id -Force -ErrorAction SilentlyContinue
}

# Put back the autorun file this run displaced, or remove the copy it added.
# Anything starting with 'NOT' means the autorun folder was left changed.
function Restore-AutorunCopy {
  param([string]$Backup, [string]$Path, [bool]$HadOriginal)
  if ($HadOriginal) {
    if (-not ($Backup -and (Test-Path -LiteralPath $Backup))) {
      return 'NOT RESTORED: the backup is gone'
    }
    try {
      Copy-Item -LiteralPath $Backup -Destination $Path -Force -ErrorAction Stop
    } catch {
      return "NOT RESTORED: $($_.Exception.Message)"
    }
    if (-not (Test-Path -LiteralPath $Path)) { return 'NOT RESTORED: the copy left no file behind' }
    return 'restored the file that was here before'
  }
  if (Test-Path -LiteralPath $Path) {
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $Path) { return 'NOT REMOVED: the installed copy is still there' }
  }
  return 'removed the copy this run installed'
}

# The newest backup a run left in its folder: after a run is cut short between installing its copy
# and restoring, this is the only copy of the file that was there. Absent when no run displaced
# anything, or when none of them was forced onto an existing file.
function Get-LatestAutorunBackup {
  param([string]$Dir)
  if (-not $Dir -or -not (Test-Path -LiteralPath $Dir)) { return $null }
  $found = @(Get-ChildItem -LiteralPath $Dir -Filter 'autorun-backup-*.lua' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending)
  if ($found.Count -eq 0) { return $null }
  return $found[0].FullName
}

function Get-FileVersionString {
  param([string]$Path)
  if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $null }
  try {
    $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    if ($vi.FileVersion) { return $vi.FileVersion }
    if ($vi.ProductVersion) { return $vi.ProductVersion }
  } catch { }
  return $null
}

function Get-FileSha256 {
  param([string]$Path)
  if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $null }
  try { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower() } catch { return $null }
}

# sha256 of the driver and the three scripts it loads, in script-hashes.txt form and order, so
# a capture can be tied to the files that produced it. tests/verify-capture.js compares the two.
function Get-ScriptHashes {
  $entries = @(
    'UEInfoScanner.LUA',
    'UEAPIPreflightSelfTest.LUA',
    'UEInfoStructureDissect.LUA',
    'tests/autorun/preflight_driver.lua'
  )
  $parts = @()
  foreach ($entry in $entries) {
    $hash = Get-FileSha256 -Path (Join-Path $repo $entry)
    if (-not $hash) { return $null }
    $parts += "$hash  $entry"
  }
  return ($parts -join '; ')
}

# Judge a finished capture with tests/verify-capture.js and return the one-line verdict for the
# run record. Nothing here changes the exit code: the capture is judged, not gated. -Claims asks the
# other question - how this capture stands against the numbers 5.4, 5.4.1 and 5.5 quote - so the two
# verdicts are recorded apart: a capture from another build can have every section and still
# disagree with those numbers, and only the claims line should fail for that.
function Invoke-CaptureVerifier {
  param([string]$CapturePath, [switch]$Claims)
  $what = if ($Claims) { 'claims' } else { 'capture' }
  # An unjudged capture is said out loud, not just recorded: silence here would look like a pass.
  $verifier = Join-Path $repo 'tests\verify-capture.js'
  if (-not (Test-Path -LiteralPath $verifier)) {
    $missing = 'not checked (tests/verify-capture.js is missing)'
    Write-Host "$what verdict: $missing"
    return $missing
  }
  $js = $null
  foreach ($name in @('node', 'bun')) {
    $found = Get-Command $name -ErrorAction SilentlyContinue
    if ($found) { $js = $found.Source; break }
  }
  if (-not $js) {
    $missing = 'not checked (no node or bun on PATH)'
    Write-Host "$what verdict: $missing"
    return $missing
  }
  # --sections-only keeps the claims line to the claims: saying which run produced the capture is
  # the capture verdict's job, and it already did it by reading this same record.
  $verifierArgs = @($verifier, '--capture', $CapturePath)
  if ($Claims) { $verifierArgs += @('--sections-only', '--claims') }
  try {
    $text = (& $js @verifierArgs 2>&1 | Out-String)
    $code = $LASTEXITCODE
  } catch {
    return "not checked ($($_.Exception.Message))"
  }
  $checks = [regex]::Match($text, '(\d+) checks passed').Groups[1].Value
  if ($code -eq 0) {
    $verdict = "pass ($checks checks)"
    Write-Host "$what verdict: $verdict"
    return $verdict
  }
  # Every failing check is printed; the record keeps the count and the first two, cut short, so a
  # capture from another build does not write a paragraph into run.txt.
  $fails = @(($text -split "`r?`n") | Where-Object { $_ -match '^FAIL ' } | ForEach-Object { $_ -replace '^FAIL\s+', '' })
  Write-Host "$what verdict: FAIL"
  foreach ($line in $fails) { Write-Host "  FAIL $line" }
  if ($fails.Count -eq 0) { return "fail: the verifier exited $code" }
  $shown = @($fails | Select-Object -First 2 | ForEach-Object { if ($_.Length -gt 120) { $_.Substring(0, 120) + '...' } else { $_ } })
  $more = $fails.Count - $shown.Count
  $why = ($shown -join ' | ')
  if ($more -gt 0) { $why = "$why (and $more more)" }
  return "fail: $($fails.Count) checks failed: $why"
}

# Names of this process's ancestors, nearest first. Stops where the chain breaks: a
# launcher that has already exited leaves a parent id that no longer resolves.
function Get-ProcessAncestry {
  param([int]$ProcessId, [int]$Depth = 8)
  $names = @()
  $id = $ProcessId
  for ($i = 0; $i -lt $Depth -and $id; $i++) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    if (-not $p) { break }
    if ($i -gt 0) { $names += $p.Name }
    $id = $p.ParentProcessId
  }
  return $names
}

# Keep a version usable in a file name. Prefer the leading dotted number: file
# versions can carry a build suffix ('10.0.26100.10012 (WinBuild.160101.0800)').
function ConvertTo-Tag {
  param([string]$Value)
  if (-not $Value) { return 'unknown' }
  $m = [regex]::Match($Value, '^\d+(?:\.\d+)+')
  if ($m.Success) { return $m.Value }
  $tag = ($Value -replace '[^A-Za-z0-9._-]', '-').Trim('-')
  while ($tag -match '--') { $tag = $tag -replace '--', '-' }
  if (-not $tag) { return 'unknown' }
  return $tag
}

# The run record: what was run, on which builds, and how it ended. Settled up
# front so an early exit still leaves an auditable file behind.
$record = [ordered]@{
  'written'              = $null
  'cheat engine'         = $null
  'cheat engine version' = $null
  'cheat engine sha256'  = $null
  'target'               = $Target
  'target pid'           = $null
  'target started'       = $null
  'target exe'           = $null
  'target version'       = $null
  'target sha256'        = $null
  'target command line'  = $null
  'module list readable' = $null
  'EasyAntiCheat loaded' = $null
  'EasyAntiCheat launcher' = $null
  'EasyAntiCheat service' = $null
  'EasyAntiCheat warning' = $null
  'capture'              = '(not written: the run stopped before configuring)'
  'attach log'           = $attach
  'exit code'            = $null
}

function Write-RunRecord {
  param([int]$Code)
  $record['written']   = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  $record['exit code'] = $Code
  $lines = @('preflight run record')
  foreach ($k in $record.Keys) {
    $v = $record[$k]
    if ($null -eq $v -or "$v" -eq '') { $v = 'unknown' }
    $lines += ('{0,-24}{1}' -f ($k + ':'), $v)
  }
  $path = Join-Path $OutDir 'run.txt'
  try {
    if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
    [System.IO.File]::WriteAllText($path, (($lines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "run record: $path"
  } catch {
    Write-Host "COULD NOT WRITE RUN RECORD: $($_.Exception.Message)"
  }
  return $Code
}

$ce = Find-CheatEngine -Explicit $CheatEngine
$autorun = if ($ce) { Join-Path (Split-Path -Parent $ce) 'autorun\zz_run_on_game.lua' } else { $null }

if ($ce) {
  $record['cheat engine']         = $ce
  $record['cheat engine version'] = Get-FileVersionString -Path $ce
  $record['cheat engine sha256']  = Get-FileSha256 -Path $ce
}
$ceTag = ConvertTo-Tag -Value $record['cheat engine version']

# -Recover is the way back from a run that died between installing its autorun copy and restoring it:
# Cheat Engine's folder holds this tool's file and the run folder's backup is the only copy of what
# was there. It needs no game, no capture and no record, and it starts nothing.
if ($Recover) {
  Write-Host "== recover: put back an autorun file an interrupted run left displaced"
  if (-not $ce) {
    Write-Host "Cheat Engine not found, so its autorun folder is unknown: install it, or pass -CheatEngine <path to cheatengine-x86_64.exe>."
    # The copy cannot be put back from here, but the backup is still the only copy of that file:
    # name it, so the file can be restored by hand instead of hunted for.
    $stranded = Get-LatestAutorunBackup -Dir $OutDir
    if ($stranded) {
      Write-Host "Newest backup there: $stranded (put it back over zz_run_on_game.lua by hand if the autorun folder still holds this tool's file)."
    }
    exit 4
  }
  $backup = Get-LatestAutorunBackup -Dir $OutDir
  if (-not $backup) {
    Write-Host "nothing to recover: no autorun-backup-*.lua in $OutDir"
    exit 0
  }
  $autorunDir = Split-Path -Parent $autorun
  if (-not (Test-Path -LiteralPath $autorunDir)) {
    Write-Host "REFUSING: there is no autorun folder at $autorunDir; the backup is untouched at $backup"
    exit 7
  }
  $backupHash = Get-FileSha256 -Path $backup
  $currentHash = Get-FileSha256 -Path $autorun
  if ($currentHash -and $backupHash -and ($currentHash -eq $backupHash)) {
    Write-Host "already in place: $autorun matches $backup; nothing written"
    exit 0
  }
  $recovered = Restore-AutorunCopy -Backup $backup -Path $autorun -HadOriginal $true
  Write-Host ("autorun: " + $recovered)
  if ($recovered -like 'NOT*') {
    Write-Host "AUTORUN FILE LEFT CHANGED: $recovered"
    Write-Host "Backup: $backup"
    exit 7
  }
  Write-Host "recovered $autorun from $backup"
  Write-Host ("  was: " + $(if ($currentHash) { $currentHash } else { '(no file there)' }))
  Write-Host ("  now: " + $backupHash)
  exit 0
}

$repoLuaPath = $repo.Replace('\', '/') + '/'
$attachLua   = $attach.Replace('\', '/')
$drvLuaPath  = $drvOut.Replace('\', '/')

Write-Host "repo:  $repo"
Write-Host "out:   $OutDir"

# --- 1. the game -------------------------------------------------------------
Write-Host "== 1. target"
$name = $Target -replace '\.exe$', ''
$gameTag = 'unknown-game'
$game = Get-Process -Name $name -ErrorAction SilentlyContinue | Select-Object -First 1

# -Wait covers clicking Play just before starting this: poll instead of failing at once.
# Dry runs and configure-only runs never wait, so they stay instant.
if (-not $game -and $Wait -gt 0 -and -not ($DryRun -or $ConfigureOnly)) {
  $waitStart = Get-Date
  $waitDeadline = $waitStart.AddSeconds($Wait)
  Write-Host "waiting up to $Wait s for $Target to appear"
  $nextNotice = $waitStart.AddSeconds(15)
  while (-not $game -and (Get-Date) -lt $waitDeadline) {
    Start-Sleep -Seconds 2
    $game = Get-Process -Name $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $game -and (Get-Date) -ge $nextNotice) {
      Write-Host ("  still waiting ({0:N0}s of {1})" -f ((Get-Date) - $waitStart).TotalSeconds, $Wait)
      $nextNotice = (Get-Date).AddSeconds(15)
    }
  }
  if ($game) { Write-Host ("appeared after {0:N0}s" -f ((Get-Date) - $waitStart).TotalSeconds) }
}

if (-not $game) {
  if ($Wait -gt 0 -and -not ($DryRun -or $ConfigureOnly)) { Write-Host "NOT RUNNING: $Target (nothing appeared in $Wait s)" }
  else { Write-Host "NOT RUNNING: $Target" }
  if (-not ($DryRun -or $ConfigureOnly)) {
    Write-Host "Start it first with its anti-cheat off, then run this again."
    exit (Write-RunRecord -Code 2)
  }
  Write-Host "(continuing without it: dry run or configure only)"
} else {
  Write-Host ("running: {0} pid={1} started={2}" -f $game.ProcessName, $game.Id, $game.StartTime)

  $record['target'] = $game.ProcessName
  $record['target pid'] = $game.Id
  try { $record['target started'] = $game.StartTime.ToString('yyyy-MM-dd HH:mm:ss') } catch { }
  try { $exePath = $game.Path } catch { $exePath = $null }
  if ($exePath) {
    $record['target exe']     = $exePath
    $record['target version'] = Get-FileVersionString -Path $exePath
    $record['target sha256']  = Get-FileSha256 -Path $exePath
    if ($record['target version']) { $gameTag = ConvertTo-Tag -Value $record['target version'] }
  }

  $cmdline = (Get-CimInstance Win32_Process -Filter "ProcessId = $($game.Id)" -ErrorAction SilentlyContinue).CommandLine
  Write-Host "command line: $cmdline"
  $record['target command line'] = $cmdline

  # A list that could not be read and a list with no EasyAntiCheat in it are
  # different statements: without the list this script may only say it could not look.
  # An empty list is the first case in disguise: for a process out of reach, Get-Process
  # returns no exception and no entries, so the process's own image has to be present
  # before "no EasyAntiCheat" means anything.
  $eacModule = $null
  $modulesReadable = $false
  $moduleError = $null
  try {
    $mods = @($game.Modules)
    if ($mods.Count -gt 0 -and ($mods | Where-Object { $_.ModuleName -like ($game.ProcessName + '.*') })) {
      $modulesReadable = $true
      $eacModule = ($mods | Where-Object { $_.ModuleName -match 'EasyAntiCheat' } | Select-Object -First 1).ModuleName
    } else {
      $moduleError = "the list came back with $($mods.Count) entries and no $($game.ProcessName) image"
    }
  } catch {
    $moduleError = $_.Exception.Message
  }
  if ($modulesReadable) { $record['module list readable'] = 'yes' }
  else {
    $record['module list readable'] = "no: $moduleError"
    Write-Host "module list unavailable (this needs elevation): $moduleError"
  }

  if ($eacModule) {
    Write-Host "EASY ANTI-CHEAT LOADED: $eacModule"
    $record['EasyAntiCheat loaded'] = "yes ($eacModule)"
  } elseif ($modulesReadable) {
    Write-Host "no EasyAntiCheat module in the process"
    $record['EasyAntiCheat loaded'] = 'no'
  } else {
    Write-Host "EasyAntiCheat state unknown: the module list could not be read"
    $record['EasyAntiCheat loaded'] = 'unknown (module list unreadable)'
  }

  # Anti-cheat is live for *this* process when it launched the process or sits inside it.
  # An EAC service running somewhere on the machine protects nothing by itself: it can be
  # left over from another game, so it is recorded and printed but never blocks a run.
  $eacLaunchers = @()
  foreach ($ancestorName in (Get-ProcessAncestry -ProcessId $game.Id)) {
    if ($ancestorName -match '^(EasyAntiCheat|start_protected_game)') { $eacLaunchers += $ancestorName }
  }
  if ($eacLaunchers.Count -gt 0) {
    Write-Host "EASY ANTI-CHEAT LAUNCHED THIS PROCESS: $($eacLaunchers -join ', ')"
    $record['EasyAntiCheat launcher'] = "yes ($($eacLaunchers -join ', ') in ancestry)"
  } else {
    $record['EasyAntiCheat launcher'] = 'none in ancestry'
  }

  $eacService = Get-Service -Name 'EasyAntiCheat*' -ErrorAction SilentlyContinue | Select-Object -First 1
  $eacServiceLive = $false
  if ($eacService) {
    $record['EasyAntiCheat service'] = "$($eacService.Name) = $($eacService.Status) (machine-wide; not a refusal condition)"
    if ($eacService.Status -ne 'Stopped') { $eacServiceLive = $true }
  } else {
    $record['EasyAntiCheat service'] = 'not installed (machine-wide; not a refusal condition)'
  }

  # Anti-cheat-free means, for this process: the flag is present, the module list was
  # actually read and showed no EAC module, and no EAC launcher is in its ancestry. The
  # flag alone has been observed with EAC still live, which is why it is not used alone.
  $clean = $cmdline -and ($cmdline -match '-no-?eac') -and $modulesReadable -and (-not $eacModule) -and ($eacLaunchers.Count -eq 0)

  # A pass while the EAC service is live can be a false allow: the flag and a quiet module
  # list can both hold while anti-cheat is still running. Say so loudly, but do not refuse;
  # -Force is the only override and a warning must not become a second, hidden gate.
  if ($clean -and $eacServiceLive) {
    $eacProc = Get-Process -Name 'EasyAntiCheat_EOS' -ErrorAction SilentlyContinue | Select-Object -First 1
    $where = if ($eacProc) { "$($eacService.Name) = $($eacService.Status), EasyAntiCheat_EOS.exe pid $($eacProc.Id)" } else { "$($eacService.Name) = $($eacService.Status)" }
    $record['EasyAntiCheat warning'] = "possible false allow: $where while this process passed every check"
    # One line for both facts: the service state and the warning. The separate note below
    # is skipped in this case so the same thing is not said twice.
    Write-Host "WARNING: possible false allow. $where on this machine, which is not a refusal by itself, yet this process passed with -no-eac and no EasyAntiCheat module; confirm the anti-cheat-disabled entry before trusting this run."
  } elseif ($clean) {
    $record['EasyAntiCheat warning'] = 'none'
  } else {
    $record['EasyAntiCheat warning'] = 'not evaluated (the run is refused)'
  }

  if ($eacService -and -not ($clean -and $eacServiceLive)) {
    Write-Host "note: $($eacService.Name) service is $($eacService.Status) on this machine; that alone does not refuse this run"
  }

  if (-not $clean) {
    if (-not $modulesReadable) {
      Write-Host "REFUSING: the module list could not be read, so anti-cheat state cannot be verified for this process."
    }
    if ($eacLaunchers.Count -gt 0) {
      Write-Host "REFUSING: this process was launched by $($eacLaunchers -join ', '), so anti-cheat is protecting it."
    }
    Write-Host "REFUSING: this process is not verifiably anti-cheat-free. Attaching can get the account banned."
    Write-Host "Relaunch the game from its anti-cheat-disabled entry, then run this again."
    if (-not $Force) { if (-not $DryRun) { exit (Write-RunRecord -Code 3) } }
    Write-Host "(continuing: dry run or -Force)"
  }
}

# Named after both builds: a log then names the Cheat Engine and game versions
# that produced it, not only the day it was taken.
$capture    = Join-Path $OutDir ("run-capture-$ceTag-$gameTag.txt")
$captureLua = $capture.Replace('\', '/')
$record['capture'] = $capture

# --- 2. configure ------------------------------------------------------------
Write-Host "== 2. configure"
$wrap = Get-Content -LiteralPath $wrapSrc -Raw
$wrap = $wrap -replace "local ROOT\s*= '[^']*'", "local ROOT   = '$repoLuaPath'"
$wrap = $wrap -replace "local TARGET\s*= '[^']*'", "local TARGET = '$Target'"
$wrap = $wrap -replace "local LOG\s*= [^\r\n]*", "local LOG    = '$attachLua'"
$wrap = $wrap -replace "local DRIVER\s*= [^\r\n]*", "local DRIVER = '$drvLuaPath'"

$drv = Get-Content -LiteralPath $drvSrc -Raw
$drv = $drv -replace "local ROOT\s*= '[^']*'", "local ROOT = '$repoLuaPath'"
$drv = $drv -replace "local LOG\s*= '[^']*'", "local LOG  = '$captureLua'"

Write-Host "wrapper ROOT/TARGET/LOG: $repoLuaPath | $Target | $attachLua"
Write-Host "driver  ROOT/LOG:        $repoLuaPath | $captureLua"
Write-Host "wrapper DRIVER:          $drvLuaPath"
Write-Host "cheat engine:            $(if ($ce) { $ce } else { '(not found)' })"

if ($DryRun) {
  Write-Host "== dry run: nothing written, nothing launched"
  Write-Host "configured wrapper lines:"
  $wrap -split "`r?`n" | Where-Object { $_ -match '^local (ROOT|TARGET|LOG|DRIVER)' } | ForEach-Object { Write-Host "  $_" }
  Write-Host "configured driver lines:"
  $drv -split "`r?`n" | Where-Object { $_ -match '^local (ROOT|LOG)' } | ForEach-Object { Write-Host "  $_" }
  Write-Host "would install: $(if ($autorun) { $autorun } else { '(no Cheat Engine found)' })"
  exit 0
}

if (-not $ce) {
  Write-Host "Cheat Engine not found: install it, or pass -CheatEngine <path to cheatengine-x86_64.exe>."
  exit (Write-RunRecord -Code 4)
}

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

# no BOM: Cheat Engine's dofile refuses a Lua file that starts with one
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($wrapOut, $wrap, $utf8NoBom)
[System.IO.File]::WriteAllText($drvOut, $drv, $utf8NoBom)
Write-Host "configured: $wrapOut"
Write-Host "configured: $drvOut"

# recorded for every run that gets this far, so the capture can be verified against the scripts
$record['script hashes'] = Get-ScriptHashes
# And against the prose: the same shape as a script hash, so the record names the file its verdicts
# were taken against and the hash says which revision of it.
$docSha = Get-FileSha256 -Path (Join-Path $repo 'PREFLIGHT_VERIFY.md')
$record['doc sha256'] = if ($docSha) { "$docSha  PREFLIGHT_VERIFY.md" } else { 'unknown (PREFLIGHT_VERIFY.md is unreadable)' }

if ($ConfigureOnly) {
  Write-Host "== configure only: no Cheat Engine launched"
  exit 0
}

# --- 3. run ------------------------------------------------------------------
$autorunDir = Split-Path -Parent $autorun
if (-not (Test-Path -LiteralPath $autorunDir)) {
  Write-Host "MISSING autorun folder: $autorunDir"
  exit (Write-RunRecord -Code 4)
}
if ((Test-Path -LiteralPath $autorun) -and -not $Force) {
  Write-Host "REFUSING: $autorun already exists (another run, or a leftover copy). Re-run with -Force."
  # A backup this folder holds that the installed file does not match is what a run cut short before
  # its restore looks like afterwards, so name the way back instead of only refusing.
  $leftover = Get-LatestAutorunBackup -Dir $OutDir
  if ($leftover -and ((Get-FileSha256 -Path $leftover) -ne (Get-FileSha256 -Path $autorun))) {
    Write-Host "an earlier run may have died before it could put the file back: $leftover holds what was there."
    Write-Host "Re-run with -Recover to put that copy back before anything else."
  }
  exit (Write-RunRecord -Code 5)
}

# An autorun file reached with -Force belongs to someone else until this run ends.
$hadAutorun = Test-Path -LiteralPath $autorun
$autorunBackup = $null
if ($hadAutorun) {
  $autorunBackup = Join-Path $OutDir ('autorun-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.lua')
  Copy-Item -LiteralPath $autorun -Destination $autorunBackup -Force
  Write-Host "existing autorun copy backed up to $autorunBackup"
}

Copy-Item -LiteralPath $wrapOut -Destination $autorun -Force
Write-Host "== 3. installed autorun copy, starting Cheat Engine"
# This run owns $capture for its own CE + game build pair; an older file under the
# same name would otherwise be read as this run's result.
if (Test-Path $capture) { Write-Host "replacing earlier capture: $capture"; Remove-Item $capture -Force }
if (Test-Path $attach)  { Remove-Item $attach -Force }

$ceProc = Start-Process -FilePath $ce -PassThru
$ceId = $ceProc.Id
$deadline = (Get-Date).AddSeconds($Timeout)
Write-Host "waiting up to $Timeout s for the capture to say done"
$finished = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  if (Test-Path $capture) {
    $txt = Get-Content -LiteralPath $capture -Raw -ErrorAction SilentlyContinue
    if ($txt -and $txt -match '(?m)^done\s*$') { $finished = $true; break }
  }
  if (Test-Path $attach) {
    $aTxt = Get-Content -LiteralPath $attach -Raw -ErrorAction SilentlyContinue
    if ($aTxt -match 'opened=false' -or $aTxt -match 'pid=nil') { Write-Host "attach failed (see attach log); stopping"; break }
  }
  if ($ceProc -and $ceProc.HasExited) { Write-Host "Cheat Engine exited early (code $($ceProc.ExitCode))"; break }
}
Write-Host "capture finished=$finished"

Start-Sleep -Seconds 2
if (Get-Process -Id $ceId -ErrorAction SilentlyContinue) {
  Stop-ProcessTree -Id $ceId
  Write-Host "stopped Cheat Engine pid $ceId and its children"
} else {
  Write-Host "Cheat Engine pid $ceId had already exited; nothing stopped"
}
# A lost autorun file outranks the scan result: exit 7 wins over 0 and 6.
function Get-RunExitCode {
  param([bool]$RestoreFailed, [bool]$Finished)
  if ($RestoreFailed) { return 7 }
  if ($Finished) { return 0 }
  return 6
}

$restoreMsg = Restore-AutorunCopy -Backup $autorunBackup -Path $autorun -HadOriginal $hadAutorun
Write-Host ("autorun: " + $restoreMsg)
$restoreFailed = $restoreMsg -like 'NOT*'
if ($restoreFailed) {
  Write-Host "###############################################################"
  Write-Host "AUTORUN FILE LEFT CHANGED: $restoreMsg"
  Write-Host "$autorun was written by this run and its previous contents were not put back."
  Write-Host "$(if ($autorunBackup) { "Backup: $autorunBackup" } else { 'No backup was made.' })"
  Write-Host "Check that file before trusting Cheat Engine's autorun folder again. Exiting 7."
  Write-Host ("To put the backup back instead of editing by hand: -Recover -OutDir '{0}' -CheatEngine '{1}'" -f $OutDir, $ce)
  Write-Host "###############################################################"
}

# The record carries the final exit code, so it is written once that is settled and
# before the logs are echoed: it survives even if printing them fails.
$exitCode = Get-RunExitCode -RestoreFailed $restoreFailed -Finished $finished
$record['capture verdict'] = 'not judged (no capture finished)'
$record['claims verdict']  = 'not judged (no capture finished)'
Write-RunRecord -Code $exitCode | Out-Null
# The verifier reads the record beside the capture, so it judges the same run.txt this run
# leaves behind; the record is written again with what it said. The claims are judged after the
# capture is, against the same file, and neither verdict touches the exit code.
if ($finished -and (Test-Path -LiteralPath $capture)) {
  $record['capture verdict'] = Invoke-CaptureVerifier -CapturePath $capture
  $record['claims verdict']  = Invoke-CaptureVerifier -CapturePath $capture -Claims
  Write-RunRecord -Code $exitCode | Out-Null
}

# --- 4. logs -----------------------------------------------------------------
Write-Host "== 4. attach log ($attach)"
if (Test-Path $attach) { Get-Content -LiteralPath $attach } else { Write-Host "(no attach log: the wrapper did not run)" }
Write-Host "== 5. capture ($capture)"
if (Test-Path $capture) { Get-Content -LiteralPath $capture } else { Write-Host "(no capture)" }

exit $exitCode
