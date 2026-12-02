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
#>
param(
  [string]$Target = 'MCC-Win64-Shipping.exe',
  [string]$CheatEngine,
  [string]$OutDir,
  [switch]$DryRun,
  [switch]$ConfigureOnly,
  [switch]$Force
)

$ErrorActionPreference = 'Continue'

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
$capture = Join-Path $OutDir 'run-capture.txt'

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

$ce = Find-CheatEngine -Explicit $CheatEngine
$autorun = if ($ce) { Join-Path (Split-Path -Parent $ce) 'autorun\zz_run_on_game.lua' } else { $null }

$repoLuaPath = $repo.Replace('\', '/') + '/'
$attachLua   = $attach.Replace('\', '/')
$captureLua  = $capture.Replace('\', '/')
$drvLuaPath  = $drvOut.Replace('\', '/')

Write-Host "repo:  $repo"
Write-Host "out:   $OutDir"

# --- 1. the game -------------------------------------------------------------
Write-Host "== 1. target"
$name = $Target -replace '\.exe$', ''
$game = Get-Process -Name $name -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $game) {
  Write-Host "NOT RUNNING: $Target"
  if (-not ($DryRun -or $ConfigureOnly)) {
    Write-Host "Start it first with its anti-cheat off, then run this again."
    exit 2
  }
  Write-Host "(continuing without it: dry run or configure only)"
} else {
  Write-Host ("running: {0} pid={1} started={2}" -f $game.ProcessName, $game.Id, $game.StartTime)

  $cmdline = (Get-CimInstance Win32_Process -Filter "ProcessId = $($game.Id)" -ErrorAction SilentlyContinue).CommandLine
  Write-Host "command line: $cmdline"

  $eacModule = $null
  try {
    $eacModule = ($game.Modules | Where-Object { $_.ModuleName -match 'EasyAntiCheat' } | Select-Object -First 1).ModuleName
  } catch {
    Write-Host "module list unavailable (this needs elevation): $($_.Exception.Message)"
  }
  if ($eacModule) { Write-Host "EASY ANTI-CHEAT LOADED: $eacModule" }
  elseif ($cmdline) { Write-Host "no EasyAntiCheat module visible in the process" }

  # The process only counts as anti-cheat-free when the flag is present and no
  # EAC module is loaded; the flag alone has been observed with EAC still live.
  $clean = $cmdline -and ($cmdline -match '-no-?eac') -and (-not $eacModule)
  if (-not $clean) {
    Write-Host "REFUSING: this process is not verifiably anti-cheat-free. Attaching can get the account banned."
    Write-Host "Relaunch the game from its anti-cheat-disabled entry, then run this again."
    if (-not $Force) { if (-not $DryRun) { exit 3 } }
    Write-Host "(continuing: dry run or -Force)"
  }
}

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
  exit 4
}

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

# no BOM: Cheat Engine's dofile refuses a Lua file that starts with one
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($wrapOut, $wrap, $utf8NoBom)
[System.IO.File]::WriteAllText($drvOut, $drv, $utf8NoBom)
Write-Host "configured: $wrapOut"
Write-Host "configured: $drvOut"

if ($ConfigureOnly) {
  Write-Host "== configure only: no Cheat Engine launched"
  exit 0
}

# --- 3. run ------------------------------------------------------------------
$autorunDir = Split-Path -Parent $autorun
if (-not (Test-Path -LiteralPath $autorunDir)) {
  Write-Host "MISSING autorun folder: $autorunDir"
  exit 4
}
if ((Test-Path -LiteralPath $autorun) -and -not $Force) {
  Write-Host "REFUSING: $autorun already exists (another run, or a leftover copy). Re-run with -Force."
  exit 5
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
if (Test-Path $capture) { Remove-Item $capture -Force }
if (Test-Path $attach)  { Remove-Item $attach -Force }

$ceProc = Start-Process -FilePath $ce -PassThru
$ceId = $ceProc.Id
$deadline = (Get-Date).AddSeconds(600)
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
  Write-Host "###############################################################"
}

# --- 4. logs -----------------------------------------------------------------
Write-Host "== 4. attach log ($attach)"
if (Test-Path $attach) { Get-Content -LiteralPath $attach } else { Write-Host "(no attach log: the wrapper did not run)" }
Write-Host "== 5. capture ($capture)"
if (Test-Path $capture) { Get-Content -LiteralPath $capture } else { Write-Host "(no capture)" }

exit (Get-RunExitCode -RestoreFailed $restoreFailed -Finished $finished)
