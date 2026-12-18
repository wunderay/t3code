# Updates an installed T3 Code desktop app on Windows with nobody at the keyboard: records the
# threads at work, waits for an idle shutdown, installs a server.asar patch or a full installer, starts the app
# again, puts the old build back if the new one does not come up, and records which threads the
# server continued. It sends threads nothing: a message would race the server's own continuation and
# could queue a second turn. Windows PowerShell 5.1.
#
#   powershell -ExecutionPolicy Bypass -File update-desktop.ps1 -ServerAsar C:\build\server.asar -Detach
#   powershell -ExecutionPolicy Bypass -File update-desktop.ps1 -Installer C:\build\T3-Code-x64.exe -Detach
#
# -Detach is for a caller that runs inside the app, such as an agent in a thread: the update then
# runs hidden, outside the app's process tree, and survives the app closing.
# Enable Restart when idle under Maintenance and leave one window unfocused. A timeout defers
# the update without closing a window, killing a process or changing the install.

[CmdletBinding()]
param(
  [string]$ServerAsar,
  [string]$Installer,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\t3code"),
  [string]$T3Home = $(if ($env:T3CODE_HOME) { $env:T3CODE_HOME } else { Join-Path $HOME ".t3" }),
  # The command that runs the t3 CLI, program first. Default: the one bundled with the app.
  [string[]]$Cli,
  # Arguments the app is started with. Tests start a stand-in.
  [string[]]$AppArguments = @(),
  [int]$StopTimeoutSec = 3600,
  [int]$StartTimeoutSec = 180,
  [int]$ResumeWaitSec = 120,
  [int]$KeepBackups = 2,
  [switch]$Detach,
  [string]$RunDir
)

$ErrorActionPreference = "Stop"
# A detached run reads its parameters from here: -File cannot pass arrays.
$parametersFile = if ($RunDir) { Join-Path $RunDir "parameters.json" }
if ($parametersFile -and (Test-Path -LiteralPath $parametersFile)) {
  $saved = Get-Content -LiteralPath $parametersFile -Raw | ConvertFrom-Json
  foreach ($property in $saved.PSObject.Properties) { Set-Variable -Name $property.Name -Value $property.Value }
}
$WorkingStatuses = @("preparing", "queued", "starting", "running", "waiting")

if ([bool]$ServerAsar -eq [bool]$Installer) { throw "Pass exactly one of -ServerAsar or -Installer." }
$payload = (Resolve-Path -LiteralPath $(if ($ServerAsar) { $ServerAsar } else { $Installer })).Path
$InstallDir = (Resolve-Path -LiteralPath $InstallDir).Path
$appExe = @(Get-ChildItem -LiteralPath $InstallDir -Filter *.exe | Where-Object { $_.Name -notlike "Uninstall*" })
if ($appExe.Count -ne 1) { throw "Expected one app executable in $InstallDir, found $($appExe.Count)." }
$appExe = $appExe[0].FullName
$resources = Join-Path $InstallDir "resources"
$userData = Join-Path $T3Home "userdata"
$runtimeFile = Join-Path $userData "server-runtime.json"
$updatesDir = Join-Path $T3Home "updates"

if (-not $RunDir) {
  $RunDir = Join-Path $updatesDir (Get-Date -Format "yyyyMMdd-HHmmss")
  New-Item -ItemType Directory -Force -Path $RunDir | Out-Null
}
$logFile = Join-Path $RunDir "update.log"
$backupDir = Join-Path $RunDir "backup"

function Write-Log([string]$Message) {
  $line = "{0} {1}" -f (Get-Date -Format "o"), $Message
  Add-Content -LiteralPath $logFile -Value $line -Encoding utf8
  Write-Host $line
}

if ($Detach) {
  $saved = @{}
  foreach ($entry in $PSBoundParameters.GetEnumerator()) {
    if ($entry.Key -notin "Detach", "RunDir") { $saved[$entry.Key] = $entry.Value }
  }
  # The detached process starts elsewhere, without this caller's folder or environment.
  $saved[$(if ($ServerAsar) { "ServerAsar" } else { "Installer" })] = $payload
  $saved["InstallDir"] = $InstallDir
  $saved["T3Home"] = (Resolve-Path -LiteralPath $T3Home).Path
  $saved | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $RunDir "parameters.json") -Encoding utf8
  $arguments = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "`"$PSCommandPath`"", "-RunDir", "`"$RunDir`"")
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  # Created by WMI, the process is no child of the app, so closing the app cannot take it down.
  $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = "powershell.exe $($arguments -join ' ')"
    ProcessStartupInformation = $startup
  }
  if ($created.ReturnValue -ne 0) { throw "Could not start the detached update (Win32_Process.Create returned $($created.ReturnValue))." }
  Write-Output "Update started as process $($created.ProcessId). Log: $logFile"
  exit 0
}

function Invoke-Cli([string[]]$Arguments) {
  [string[]]$command = if ($Cli) { $Cli } else { @($appExe, (Join-Path $resources "server.asar\apps\server\dist\bin.mjs")) }
  $previous = $env:ELECTRON_RUN_AS_NODE, $env:T3CODE_HOME, $ErrorActionPreference
  $env:ELECTRON_RUN_AS_NODE = "1"
  $env:T3CODE_HOME = $T3Home
  # 5.1 turns a native command's stderr into terminating errors under Stop.
  $ErrorActionPreference = "Continue"
  try {
    $rest = @($command | Select-Object -Skip 1) + $Arguments
    # Piping makes Windows PowerShell wait for the GUI executable. Otherwise
    # Stop-App can mistake this short-lived CLI for a second app instance.
    $output = & $command[0] @rest 2>$null | Out-String -Stream
    if ($LASTEXITCODE -ne 0) { return $null }
    return ($output -join "`n")
  } finally {
    $env:ELECTRON_RUN_AS_NODE, $env:T3CODE_HOME, $ErrorActionPreference = $previous
  }
}

# Null when the CLI cannot say, as one from before `thread list --all` cannot.
function Get-Threads([string[]]$Statuses) {
  $arguments = @("thread", "list", "--all", "--json")
  if ($Statuses) { $arguments += @("--status", ($Statuses -join ",")) }
  $json = Invoke-Cli $arguments
  if ($null -eq $json) { return $null }
  # 5.1 passes a JSON array down the pipeline as one object; assigning it first unrolls it.
  try { $threads = $json | ConvertFrom-Json } catch { return $null }
  return , @($threads | ForEach-Object { $_ })
}

function Get-AppProcesses {
  $name = [IO.Path]::GetFileName($appExe).Replace("'", "''")
  Get-CimInstance Win32_Process -Filter "Name='$name'" | Where-Object { $_.ExecutablePath -eq $appExe }
}

function Read-Runtime {
  if (-not (Test-Path -LiteralPath $runtimeFile)) { return $null }
  try { return Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json } catch { return $null }
}

function Stop-App {
  $processes = @(Get-AppProcesses)
  if ($processes.Count -eq 0) { Write-Log "The app is not running."; return $true }
  $ids = @($processes | ForEach-Object { $_.ProcessId })
  $roots = @($processes | Where-Object { $ids -notcontains $_.ParentProcessId })
  if ($roots.Count -ne 1) { return $false }
  $rootId = $roots[0].ProcessId
  $pending = Join-Path $resources "restart-$rootId.pending"
  $accepted = "$pending.accepted"
  if (Test-Path -LiteralPath $accepted) { return $false }
  try { [IO.File]::Open($pending, 'CreateNew', 'Write', 'ReadWrite, Delete').Dispose() }
  catch { return $false }
  try {
    Write-Log "Waiting for T3 to finish work and accept an idle restart (up to $StopTimeoutSec seconds)."
    $deadline = (Get-Date).AddSeconds($StopTimeoutSec)
    while ((Get-Date) -lt $deadline -and (Test-Path -LiteralPath $pending)) {
      if (-not (Get-Process -Id $rootId -ErrorAction SilentlyContinue)) { break }
      # Desktop ignores requests older than 15 seconds if this updater goes away.
      try { [IO.File]::SetLastWriteTimeUtc($pending, [DateTime]::UtcNow) }
      catch { if (-not (Test-Path -LiteralPath $accepted)) { throw } }
      Start-Sleep -Milliseconds 500
    }
  } finally {
    # Withdraw before checking acceptance so a timeout cannot also win the rename.
    [IO.File]::Delete($pending)
  }
  if (-not (Test-Path -LiteralPath $accepted)) { return $false }
  try {
    $deadline = (Get-Date).AddSeconds(30)
    while (@(Get-AppProcesses).Count -gt 0) {
      if ((Get-Date) -ge $deadline) { return $false }
      Start-Sleep -Milliseconds 500
    }
    return $true
  } finally {
    [IO.File]::Delete($accepted)
  }
}

# True once a server other than `$PreviousPid` answers.
function Start-App([int]$PreviousPid) {
  if ($AppArguments.Count -gt 0) { Start-Process -FilePath $appExe -ArgumentList $AppArguments -WorkingDirectory $InstallDir }
  else { Start-Process -FilePath $appExe -WorkingDirectory $InstallDir }
  $deadline = (Get-Date).AddSeconds($StartTimeoutSec)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 1
    $runtime = Read-Runtime
    if ($null -eq $runtime -or $runtime.pid -eq $PreviousPid) { continue }
    if (-not (Get-Process -Id $runtime.pid -ErrorAction SilentlyContinue)) { continue }
    try {
      $response = Invoke-WebRequest -Uri $runtime.origin -UseBasicParsing -TimeoutSec 5
      if ($response.StatusCode -eq 200) { return $true }
    } catch { }
  }
  return $false
}

function Copy-Tree([string]$From, [string]$To) {
  & robocopy $From $To /MIR /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /XF *.bak | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copying $From to $To failed (robocopy $LASTEXITCODE)." }
}

$installedAsar = Join-Path $resources "server.asar"
$replacesUnpacked = $ServerAsar -and (Test-Path -LiteralPath "$payload.unpacked")

function Get-DatabaseFiles {
  @(Get-ChildItem -LiteralPath $userData -Filter "statev2.sqlite*" -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -notlike "*.rolled-back" })
}

# Call with the app closed: a clean exit folds the write-ahead log into the database and removes it.
function Backup-Install {
  New-Item -ItemType Directory -Force -Path (Join-Path $backupDir "database") | Out-Null
  # A new build may migrate the database; the old one cannot read that back.
  foreach ($file in Get-DatabaseFiles) { Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $backupDir "database") }
  if ($ServerAsar) {
    Copy-Item -LiteralPath $installedAsar -Destination $backupDir
    if ($replacesUnpacked -and (Test-Path -LiteralPath "$installedAsar.unpacked")) {
      Copy-Tree "$installedAsar.unpacked" (Join-Path $backupDir "server.asar.unpacked")
    }
  } else {
    Copy-Tree $InstallDir (Join-Path $backupDir "install")
  }
}

function Install-Payload {
  if ($ServerAsar) {
    Copy-Item -LiteralPath $payload -Destination $installedAsar -Force
    if ($replacesUnpacked) { Copy-Tree "$payload.unpacked" "$installedAsar.unpacked" }
    return
  }
  $process = Start-Process -FilePath $payload -ArgumentList "/S" -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "The installer exited with $($process.ExitCode)." }
}

function Restore-Install {
  # The new build may have written to the database, and its write-ahead log would replay onto the
  # restored one: what is there is kept beside it, never overwritten or left in place.
  foreach ($file in Get-DatabaseFiles) {
    Move-Item -LiteralPath $file.FullName -Destination "$($file.FullName).rolled-back" -Force
  }
  foreach ($file in Get-ChildItem -LiteralPath (Join-Path $backupDir "database")) {
    Copy-Item -LiteralPath $file.FullName -Destination $userData
  }
  if ($ServerAsar) {
    Copy-Item -LiteralPath (Join-Path $backupDir "server.asar") -Destination $installedAsar -Force
    $unpacked = Join-Path $backupDir "server.asar.unpacked"
    if (Test-Path -LiteralPath $unpacked) { Copy-Tree $unpacked "$installedAsar.unpacked" }
  } else {
    Copy-Tree (Join-Path $backupDir "install") $InstallDir
  }
}

function Save-Result([hashtable]$Result) {
  $Result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $RunDir "result.json") -Encoding utf8
}

Write-Log "Updating $InstallDir from $payload."
$before = Get-Threads $WorkingStatuses
if ($null -eq $before) { Write-Log "This CLI cannot list every project's threads; relying on the server to continue them." }
else {
  ConvertTo-Json -InputObject @($before) -Depth 6 | Set-Content -LiteralPath (Join-Path $RunDir "threads-before.json") -Encoding utf8
  Write-Log "$($before.Count) threads at work."
}
$previousRuntime = Read-Runtime
$previousPid = if ($previousRuntime) { [int]$previousRuntime.pid } else { 0 }

$needed = (Get-DatabaseFiles | Measure-Object -Property Length -Sum).Sum + (Get-Item -LiteralPath $payload).Length * 2
# An installer run backs up the whole install folder.
if ($Installer) { $needed += (Get-ChildItem -LiteralPath $InstallDir -Recurse -File | Measure-Object -Property Length -Sum).Sum }
$drive = (Get-Item -LiteralPath $T3Home).PSDrive
if ($drive.Free -lt $needed) { throw "Not enough free space on drive $($drive.Name) for the backup: $needed bytes needed." }

try {
  if (-not (Stop-App)) {
    Write-Log "Deferred. T3 did not confirm an idle shutdown. The install is unchanged."
    Save-Result @{ outcome = "deferred" }
    exit 1
  }
  Backup-Install
} catch {
  # Nothing is installed yet: the build in place is started again as it is.
  Write-Log "Could not close the app or back it up: $($_.Exception.Message)"
  # An app that could not be closed is still running its old server: nothing to start.
  $running = if ($previousPid -and (Get-Process -Id $previousPid -ErrorAction SilentlyContinue)) { $true } else { Start-App $previousPid }
  Write-Log $(if ($running) { "The app is running, not updated." } else { "The app did not come up again." })
  Save-Result @{ outcome = "backup_failed"; oldBuildRunning = $running }
  exit 1
}
Write-Log "Backed up to $backupDir."
$installed = $false
try {
  Install-Payload
  Write-Log "Installed."
  $installed = Start-App $previousPid
} catch {
  Write-Log "Install failed: $($_.Exception.Message)"
}
if (-not $installed) {
  Write-Log "The new build did not come up; putting the old one back."
  if (-not (Stop-App)) {
    Write-Log "Rollback deferred. T3 did not confirm an idle shutdown. Backup: $backupDir"
    Save-Result @{ outcome = "rollback_deferred"; backup = $backupDir }
    exit 1
  }
  Restore-Install
  $restored = Start-App $previousPid
  Write-Log $(if ($restored) { "The old build is running again." } else { "The old build did not come up either." })
  Save-Result @{ outcome = "rolled_back"; oldBuildRunning = $restored }
  exit 1
}
$runtime = Read-Runtime
Write-Log "Server $($runtime.serverVersion) is up (was $($previousRuntime.serverVersion))."

# The threads of `$Threads` still stalled in `$Now`: the run that was working is the latest and was
# interrupted. A run that failed, was cancelled or ended otherwise is not the update's doing.
function Select-Stalled($Threads, $Now) {
  @($Threads | Where-Object {
      $thread = $_
      $current = $Now | Where-Object { $_.threadId -eq $thread.threadId } | Select-Object -First 1
      $current -and $current.latestRunId -eq $thread.latestRunId -and $current.status -eq "interrupted"
    })
}

$resumed = @()
$stalled = @()
if ($before -and $before.Count -gt 0) {
  $deadline = (Get-Date).AddSeconds($ResumeWaitSec)
  $pending = @($before)
  $seen = $false
  while ($pending.Count -gt 0 -and (Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    $now = Get-Threads @()
    if ($null -eq $now) { continue }
    $seen = $true
    $pending = @(Select-Stalled $pending $now)
  }
  if (-not $seen) { Write-Log "The new build listed no threads; their state is unknown." }
  else {
    $resumed = @($before | Where-Object { $pending.threadId -notcontains $_.threadId } | ForEach-Object { $_.threadId })
    $stalled = @($pending | ForEach-Object { $_.threadId })
    Write-Log "$($resumed.Count) threads continued by themselves; $($stalled.Count) still interrupted: $($stalled -join ', ')."
  }
}

# Each backup holds a copy of the database and the build; only the newest are worth their space.
Get-ChildItem -LiteralPath $updatesDir -Directory | Sort-Object Name -Descending | Select-Object -Skip $KeepBackups | ForEach-Object {
  $old = Join-Path $_.FullName "backup"
  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
}
Save-Result @{
  outcome = "updated"
  serverVersion = $runtime.serverVersion
  previousServerVersion = $previousRuntime.serverVersion
  threadsAtWork = @($before | Where-Object { $_ } | ForEach-Object { $_.threadId })
  continued = $resumed
  stalled = $stalled
}
Write-Log "Done."
# Without it, PowerShell exits with the last CLI call's code, which fails when no thread was listed.
exit 0
