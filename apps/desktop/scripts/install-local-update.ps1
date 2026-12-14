# Run from the trusted local patch builder with its old/next SHA-256 manifest.
param(
  [Parameter(Mandatory)][int]$DesktopId,
  [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Patch,
  [Parameter(Mandatory)][string]$ManifestPath
)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $env:LOCALAPPDATA 'Programs\t3code\T3 Code (Beta).exe'
$base = Join-Path (Split-Path $exe) 'resources'
$manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
$names = @($manifest.PSObject.Properties.Name)
if (!$names.Count -or ($names | Where-Object { $_ -notin @('server.asar','app.asar') })) {
  throw 'Expected a T3 desktop archive manifest.'
}
function Test-StagedArchives {
  foreach ($name in $names) {
    $path = Join-Path $base $name
    if ((Test-Path -LiteralPath "$path.before-$Patch") -or
        (Get-FileHash -LiteralPath $path).Hash -ne $manifest.$name.old -or
        (Get-FileHash -LiteralPath "$path.$Patch-staged").Hash -ne $manifest.$name.next) {
      throw "T3 build changed or backup exists for $name."
    }
  }
}
$desktop = Get-Process -Id $DesktopId
if ($desktop.Path -ne $exe -or !$desktop.MainWindowHandle) { throw 'Expected the T3 desktop window.' }
Test-StagedArchives
$marker = Join-Path $base "restart-$DesktopId.pending"
$accepted = "$marker.accepted"
if (Test-Path -LiteralPath $accepted) { throw 'Another restart was accepted.' }
[IO.File]::Open($marker,'CreateNew','Write','None').Dispose()
try {
  Write-Output 'Verified staged archives. Waiting for idle approval or normal exit.'
  while (!$desktop.WaitForExit(3000)) {
    if (Test-Path -LiteralPath $accepted) { break }
    try { [IO.File]::SetLastWriteTimeUtc($marker,[DateTime]::UtcNow) }
    catch { if (!(Test-Path -LiteralPath $accepted)) { throw } }
  }
  $desktop.WaitForExit()
  $restart = Test-Path -LiteralPath $accepted
} finally {

  foreach ($file in @($marker,$accepted)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  }
}
Test-StagedArchives
$installed = @()
try {
  foreach ($name in $names) {
    $path = Join-Path $base $name
    [IO.File]::Replace("$path.$Patch-staged",$path,"$path.before-$Patch")
    $installed += $name
    if ((Get-FileHash -LiteralPath $path).Hash -ne $manifest.$name.next) {
      throw "Verification failed for $name."
    }
  }
} catch {
  foreach ($name in $installed) {
    $path = Join-Path $base $name
    [IO.File]::Replace("$path.before-$Patch",$path,"$path.$Patch-staged")
  }
  throw
}
Write-Output 'Installed and verified T3 update.'
if ($restart) { Start-Process -FilePath $exe -WindowStyle Hidden }
