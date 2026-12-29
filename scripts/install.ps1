# Installs the T3 Code CLI from a GitHub Release archive on Windows. Needs
# only PowerShell 5.1+; no Node, npm, or compiler.
#
#   irm https://t3.codes/install.ps1 | iex
#
# Environment:
#   T3CODE_CHANNEL           release train to follow: stable, nightly, or preview
#                            (default: stable; preview is a maintainers' test train)
#   T3CODE_VERSION           exact version to install (overrides T3CODE_CHANNEL)
#   T3CODE_HOME              T3 home directory (default: ~\.t3)
#   T3CODE_INSTALL_BIN_DIR   where t3.exe is linked (default: ~\.local\bin)
#   T3CODE_RELEASE_BASE_URL  mirror for releases/download (default: GitHub)
#   T3CODE_NO_PREREQUISITES  1 (or -NoPrerequisites) installs only t3: no Git,
#                            GitHub CLI or desktop app
#   T3CODE_INSTALL_CLAUDE    1 (or -InstallClaudeCode) also installs Claude Code
#   T3CODE_INSTALL_CODEX     1 (or -InstallCodex) also installs Codex CLI
#   -DesktopPrerequisites -ListPresent prints which of AvalonTools, ClaudeCode
#                            and Codex need no install, for the desktop setup page
#   T3CODE_CLAUDE_RELEASES_URL, T3CODE_CODEX_INSTALLER_URL
#                            mirrors for those vendors' downloads; the checksum
#                            and OpenAI signature are still checked
#   T3CODE_ADMIN_FEATURES    1 (or -AdminFeatures) also sets up WSL and thread
#                            isolation's sandbox, after an administrator prompt
#
# The archive is unpacked into $T3CODE_HOME\runtime\versions\<version>, the
# same layout `t3 service install` uses, so the service reuses this download.
param(
  [switch] $NoPrerequisites,
  [switch] $AdminFeatures,
  [switch] $InstallClaudeCode,
  [switch] $InstallCodex,
  [switch] $DesktopPrerequisites,
  [switch] $InstallAvalonTools,
  [switch] $ListPresent
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = "pingdotgg/t3code"
$baseUrl = if ($env:T3CODE_RELEASE_BASE_URL) { $env:T3CODE_RELEASE_BASE_URL.TrimEnd("/") } else { "https://github.com/$repo/releases/download" }
$t3Home = if ($env:T3CODE_HOME) { $env:T3CODE_HOME } else { Join-Path $HOME ".t3" }
$binDir = if ($env:T3CODE_INSTALL_BIN_DIR) { $env:T3CODE_INSTALL_BIN_DIR } else { Join-Path $HOME ".local\bin" }
# Expands `~` and makes the path absolute: .NET calls and t3.cmd take it literally, cmdlets do not.
$t3Home = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($t3Home)
# Absolute, so PATH never gets a folder that changes with the working directory.
$binDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($binDir)

function Fail([string] $message) {
  Write-Error "t3 install: $message"
  exit 1
}

$terminal = -not [Console]::IsErrorRedirected -and $env:TERM -ne "dumb"
$interactive = $terminal -and $Host.UI.SupportsVirtualTerminal
if ($interactive) {
  # Legacy code pages may support ANSI escapes but not the logo or bar glyphs.
  $glyphs = -join [char[]](0x2588, 0x2580, 0x2584, 0x25A0, 0x00B7)
  $encoding = [Console]::Error.Encoding
  $interactive = $encoding.GetString($encoding.GetBytes($glyphs)) -eq $glyphs
}
$esc = [char]27
$reset = $bold = $muted = $accent = $green = ""
if ($interactive -and -not $env:NO_COLOR) {
  $reset = "$esc[0m"; $bold = "$esc[1m"; $muted = "$esc[2m"
  $accent = "$esc[94m"; $green = "$esc[32m"
}
function Step([string] $message) {
  if ($interactive) { [Console]::Error.Write("`r$esc[2K  $muted$message$reset") }
  else { [Console]::Error.WriteLine("  $message") }
}
function Draw-Download([long] $bytes, [long] $total) {
  if (-not $interactive) { return }
  $columns = [Console]::WindowWidth
  if ($columns -le 0) { $columns = 80 }
  if ($total -gt 0 -and $columns -ge 9) {
    $percent = [Math]::Min(100, [Math]::Floor($bytes * 100.0 / $total))
    $width = [Math]::Min(32, $columns - 8)
    $filled = [int][Math]::Floor($percent * $width / 100)
    $bar = ([string][char]0x25A0) * $filled
    $rest = ([string][char]0x00B7) * ($width - $filled)
    $sizes = ("  {0:F1} / {1:F1} MB" -f ($bytes / 1MB), ($total / 1MB))
    if ($width + 7 + $sizes.Length -ge $columns) { $sizes = "" }
    [Console]::Error.Write(("`r$esc[2K  $accent$bar$reset$muted$rest$reset {0,3}%" -f $percent) + "$muted$sizes$reset")
  } else {
    $line = if ($columns -ge 32) { "  Downloading  {0:F1} MB" -f ($bytes / 1MB) } else { "  {0:F1} MB" -f ($bytes / 1MB) }
    [Console]::Error.Write("`r$esc[2K" + $line.Substring(0, [Math]::Min($line.Length, $columns - 1)))
  }
}
# Waits 1, 2, then 4 s before retrying a 408, 429, 5xx, or network error (status 0).
# Retry-After is ignored so a throttled GitHub cannot stall the install for minutes.
function Wait-Retry([int] $status, [int] $attempt) {
  if ($attempt -ge 4 -or ($status -ge 400 -and $status -lt 500 -and $status -ne 408 -and $status -ne 429)) { return $false }
  Start-Sleep -Seconds ([Math]::Pow(2, $attempt - 1))
  return $true
}
function Invoke-Retrying([scriptblock] $request) {
  for ($attempt = 1; ; $attempt++) {
    try { return & $request }
    catch { if (-not (Wait-Retry ([int]$_.Exception.Response.StatusCode) $attempt)) { throw } }
  }
}
function Fetch([string] $uri, [string] $destination, [switch] $progress) {
  if (-not $progress -or -not $interactive) {
    $ProgressPreference = if ($progress -and $terminal) { "Continue" } else { "SilentlyContinue" }
    Invoke-Retrying { Invoke-WebRequest -Uri $uri -OutFile $destination -UseBasicParsing }
    return
  }
  Add-Type -AssemblyName System.Net.Http
  $client = New-Object System.Net.Http.HttpClient
  $response = $source = $file = $null
  try {
    for ($attempt = 1; ; $attempt++) {
      try { $response = $client.GetAsync($uri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult() }
      catch { if (Wait-Retry 0 $attempt) { continue } throw }
      if ($response.IsSuccessStatusCode -or -not (Wait-Retry ([int]$response.StatusCode) $attempt)) { break }
      $response.Dispose()
    }
    $response.EnsureSuccessStatusCode() | Out-Null
    $source = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $file = [IO.File]::Create($destination)
    $buffer = New-Object byte[] 65536
    $bytes = 0L
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Draw-Download 0 $response.Content.Headers.ContentLength
    while (($count = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $file.Write($buffer, 0, $count)
      $bytes += $count
      if ($clock.ElapsedMilliseconds -ge 100) {
        Draw-Download $bytes $response.Content.Headers.ContentLength
        $clock.Restart()
      }
    }
    Draw-Download $bytes $bytes
    [Console]::Error.WriteLine()
  } finally {
    if ($file) { $file.Dispose() }
    if ($source) { $source.Dispose() }
    if ($response) { $response.Dispose() }
    $client.Dispose()
  }
}
function Install-WindowsPrerequisites {
  $results = New-Object System.Collections.Generic.List[object]
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $work = Join-Path ([IO.Path]::GetTempPath()) ("t3-install-" + [IO.Path]::GetRandomFileName())
  New-Item -ItemType Directory -Path $work | Out-Null

  function Sync-SessionPath {
    $known = @($env:Path -split ";" | ForEach-Object { $_.TrimEnd('\') })
    foreach ($scope in "Machine", "User") {
      foreach ($entry in ([string][Environment]::GetEnvironmentVariable("Path", $scope) -split ";")) {
        $entry = [Environment]::ExpandEnvironmentVariables($entry).TrimEnd('\')
        if ($entry -and $known -notcontains $entry) { $env:Path = "$env:Path;$entry"; $known += $entry }
      }
    }
  }
  function Add-UserPath([string] $folder) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")
    try {
      # Unexpanded and written back as REG_EXPAND_SZ, so entries such as %USERPROFILE%\bin keep working.
      $entries = @(([string]$key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)) -split ";" | Where-Object { $_ })
      if (($entries | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') }) -notcontains $folder.TrimEnd('\')) {
        $key.SetValue("Path", ($entries + $folder) -join ";", [Microsoft.Win32.RegistryValueKind]::ExpandString)
        # Setting any user variable broadcasts the change, so new windows see the new PATH.
        [Environment]::SetEnvironmentVariable("T3CODE_PATH_REFRESH", "1", "User")
        [Environment]::SetEnvironmentVariable("T3CODE_PATH_REFRESH", $null, "User")
      }
    } finally { $key.Dispose() }
    Sync-SessionPath
  }
  function Get-ToolVersion([string] $command) {
    # Windows PowerShell turns a native program's stderr into a terminating error under Stop.
    $ErrorActionPreference = "Continue"
    $found = Get-Command $command -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $found) { return $null }
    if ((& $found.Source --version 2>$null | Out-String) -match '(\d+)\.(\d+)\.(\d+)') { return [version]($Matches[1..3] -join ".") }
    return [version]"0.0.0"
  }
  function Get-Verified([string] $uri, [string] $expected, [string] $algorithm = "SHA256") {
    $file = Join-Path $work ([IO.Path]::GetFileName(([uri]$uri).AbsolutePath))
    Fetch $uri $file -progress
    $stream = [IO.File]::OpenRead($file)
    try { $bytes = [Security.Cryptography.HashAlgorithm]::Create($algorithm).ComputeHash($stream) } finally { $stream.Dispose() }
    $hex = -join ($bytes | ForEach-Object { $_.ToString("x2") })
    if ($hex -ne $expected.ToLowerInvariant() -and [Convert]::ToBase64String($bytes) -cne $expected) {
      throw "checksum mismatch for $([IO.Path]::GetFileName($file))"
    }
    return $file
  }
  function Get-GitHubAsset([string] $repository, [string] $pattern) {
    $release = Invoke-Retrying { Invoke-RestMethod -Uri "https://api.github.com/repos/$repository/releases/latest" -Headers @{ "User-Agent" = "t3-install" } }
    $asset = $release.assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
    if (-not $asset -or $asset.digest -notmatch '^sha256:([0-9a-f]{64})$') { throw "$repository's latest release has no checksummed $pattern" }
    return Get-Verified $asset.browser_download_url $Matches[1]
  }
  function Invoke-Installer([string] $file, [string[]] $arguments) {
    $process = Start-Process -FilePath $file -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "$([IO.Path]::GetFileName($file)) exited with code $($process.ExitCode)" }
  }
  function Install-Winget([string] $id) {
    $winget = Get-Command winget -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $winget) { return $false }
    # User scope never shows an administrator prompt; a package without one falls back to the download.
    & $winget.Source install --id $id --exact --source winget --scope user --silent --disable-interactivity --accept-package-agreements --accept-source-agreements | Out-Null
    if ($LASTEXITCODE -ne 0) { return $false }
    Sync-SessionPath
    return $true
  }
  function Install-Prerequisite([string] $name, [scriptblock] $present, [string] $wingetId, [scriptblock] $install) {
    try {
      if (& $present) { $results.Add(@($name, "already present", "")); return }
      Step "Installing $name..."
      if (-not ($wingetId -and (Install-Winget $wingetId) -and (& $present))) {
        & $install
        Sync-SessionPath
        if (-not (& $present)) { throw "still not found after installing" }
      }
      $results.Add(@($name, "installed", ""))
    } catch { $results.Add(@($name, "failed", $_.Exception.Message)) }
  }

  $gitPresent = { (Get-ToolVersion git) -ge [version]"2.42.0" }
  $ghPresent = { (Get-ToolVersion gh) -ge [version]"2.81.0" }
  $claudePresent = { (Get-Command claude -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $HOME ".local\bin\claude.exe")) }
  $codexPresent = { Get-Command codex -ErrorAction SilentlyContinue }
  if ($ListPresent) {
    Remove-Item -LiteralPath $work -Recurse -Force
    if ((& $gitPresent) -and (& $ghPresent)) { "AvalonTools" }
    if (& $claudePresent) { "ClaudeCode" }
    if (& $codexPresent) { "Codex" }
    return
  }

  if (-not $DesktopPrerequisites -or $InstallAvalonTools) {
    Install-Prerequisite "Git" $gitPresent "Git.Git" {
      $installer = Get-GitHubAsset "git-for-windows/git" "^Git-[\d.]+-$(if ($arch -eq 'arm64') { 'arm64' } else { '64-bit' })\.exe$"
      $arguments = @("/VERYSILENT", "/NORESTART", "/NOCANCEL", "/SP-", "/SUPPRESSMSGBOXES")
      # Its default folder is Program Files, which only an administrator can write.
      if (-not $isAdmin) { $arguments += "/DIR=`"$(Join-Path $env:LOCALAPPDATA 'Programs\Git')`"" }
      Invoke-Installer $installer $arguments
    }
    Install-Prerequisite "GitHub CLI" $ghPresent "GitHub.cli" {
      $archive = Get-GitHubAsset "cli/cli" "^gh_[\d.]+_windows_$(if ($arch -eq 'arm64') { 'arm64' } else { 'amd64' })\.zip$"
      $folder = Join-Path $env:LOCALAPPDATA "Programs\GitHub CLI"
      if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
      $savedProgress = $global:ProgressPreference
      try {
        $global:ProgressPreference = "SilentlyContinue"
        Expand-Archive -LiteralPath $archive -DestinationPath $folder
      } finally { $global:ProgressPreference = $savedProgress }
      Add-UserPath (Join-Path $folder "bin")
    }
  }
  # The vendors' own installers, so `claude update`, `codex` and T3 Code's Update now keep working.
  if ($InstallClaudeCode -or (-not $DesktopPrerequisites -and $env:T3CODE_INSTALL_CLAUDE -eq "1")) {
    Install-Prerequisite "Claude Code" $claudePresent "" {
      $claudeBase = if ($env:T3CODE_CLAUDE_RELEASES_URL) { $env:T3CODE_CLAUDE_RELEASES_URL.TrimEnd("/") } else { "https://downloads.claude.ai/claude-code-releases" }
      $latest = ([string](Invoke-Retrying { Invoke-RestMethod -Uri "$claudeBase/latest" })).Trim()
      if ($latest -notmatch '^\d+\.\d+\.\d+') { throw "downloads.claude.ai did not name a version" }
      $manifest = Invoke-Retrying { Invoke-RestMethod -Uri "$claudeBase/$latest/manifest.json" }
      $checksum = $manifest.platforms."win32-$arch".checksum
      if (-not $checksum) { throw "Claude Code $latest has no win32-$arch build" }
      $claude = Get-Verified "$claudeBase/$latest/win32-$arch/claude.exe" $checksum
      & $claude install latest | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "claude install exited with code $LASTEXITCODE" }
    }
  }
  if ($InstallCodex -or (-not $DesktopPrerequisites -and $env:T3CODE_INSTALL_CODEX -eq "1")) {
    Install-Prerequisite "Codex CLI" $codexPresent "" {
      $script = Join-Path $work "codex-install.ps1"
      Fetch $(if ($env:T3CODE_CODEX_INSTALLER_URL) { $env:T3CODE_CODEX_INSTALLER_URL } else { "https://chatgpt.com/codex/install.ps1" }) $script
      $signature = Get-AuthenticodeSignature -LiteralPath $script
      if ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Subject -notmatch '^CN="?OpenAI OpCo, LLC"?,') {
        throw "the Codex installer is not signed by OpenAI"
      }
      $env:CODEX_NON_INTERACTIVE = "1"
      try { & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script | Out-Null }
      finally { Remove-Item Env:CODEX_NON_INTERACTIVE }
      if ($LASTEXITCODE -ne 0) { throw "the Codex installer exited with code $LASTEXITCODE" }
    }
  }
  if (-not $DesktopPrerequisites) {
    if ($version -match '-preview\.') {
      $results.Add(@("T3 Code desktop", "skipped", "preview releases publish no desktop checksums"))
    } else {
      $nightly = $version -match '-nightly\.'
      $product = if ($nightly) { "T3 Code (Nightly)" } else { "T3 Code (Beta)" }
      $uninstallKeys = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
      Install-Prerequisite "T3 Code desktop" { Get-ItemProperty $uninstallKeys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like "$product*" } } "" {
        $feed = Join-Path $work "feed.yml"
        Fetch "$baseUrl/v$version/$(if ($nightly) { 'nightly' } else { 'latest' }).yml" $feed
        $setup = "T3-Code-$version-$arch.exe"
        if ([IO.File]::ReadAllText($feed) -notmatch "(?m)^\s*- url: '?$([regex]::Escape($setup))'?\s*\r?\n\s*sha512: '?([A-Za-z0-9+/=]+)") { throw "$setup is not in the release's update feed" }
        Invoke-Installer (Get-Verified "$baseUrl/v$version/$setup" $Matches[1] "SHA512") @("/S")
      }
    }

    $adminHint = "rerun with T3CODE_ADMIN_FEATURES=1"
    if (-not ($AdminFeatures -or $env:T3CODE_ADMIN_FEATURES -eq "1")) {
      $results.Add(@("WSL", "skipped (needs admin)", $adminHint))
      $results.Add(@("Thread isolation", "skipped (needs admin)", $adminHint))
    } else {
      try {
        $ErrorActionPreference = "Continue"
        $distros = (& wsl.exe --list --quiet 2>$null | Out-String) -replace "`0", ""
        $hasWsl = $LASTEXITCODE -eq 0 -and $distros.Trim()
        $ErrorActionPreference = "Stop"
        if ($hasWsl) { $results.Add(@("WSL", "already present", "")) }
        else {
          Step "Installing WSL..."
          $wslArguments = @("--install", "--no-launch")
          $process = if ($isAdmin) { Start-Process wsl.exe $wslArguments -Wait -PassThru -WindowStyle Hidden } else { Start-Process wsl.exe $wslArguments -Verb RunAs -Wait -PassThru -WindowStyle Hidden }
          if ($process.ExitCode -ne 0) { throw "wsl --install exited with code $($process.ExitCode)" }
          $results.Add(@("WSL", "installed", "restart Windows to finish"))
        }
      } catch { $results.Add(@("WSL", "failed", $_.Exception.Message)) }
      try {
        $srtWin = Get-ChildItem -LiteralPath $targetDir -Recurse -Filter srt-win.exe | Where-Object { $_.FullName -match "\\srt-win\\$arch\\srt-win\.exe$" } | Select-Object -First 1
        if (-not $srtWin) { throw "this release ships no srt-win for $arch" }
        Step "Setting up thread isolation..."
        # srt-win asks for administrator rights itself; 10 means the prompt was declined.
        & $srtWin.FullName install | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "srt-win install exited with code $LASTEXITCODE" }
        $results.Add(@("Thread isolation", "installed", ""))
      } catch { $results.Add(@("Thread isolation", "failed", $_.Exception.Message)) }
    }
  }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue

  if ($interactive) { [Console]::Error.Write("`r$esc[2K") }
  foreach ($row in $results) { Write-Host ("  {0,-18} {1,-22} {2}" -f $row[0], $row[1], $row[2]) }
  $signIn = @{ "GitHub CLI" = "gh auth login"; "Claude Code" = "claude, then /login"; "Codex CLI" = "codex login" }
  $ready = @($results | Where-Object { $signIn.ContainsKey($_[0]) -and $_[1] -ne "failed" })
  if ($ready) {
    Write-Host "`n  Sign in where you have an account (or later from Settings in T3 Code):"
    foreach ($row in $ready) { Write-Host "    $($row[0]): $bold$($signIn[$row[0]])$reset" }
  }
  Write-Host ""
  if ($DesktopPrerequisites -and ($results | Where-Object { $_[1] -eq "failed" })) { exit 1 }
}

if ($interactive -and -not $DesktopPrerequisites) {
  # Block characters are constructed so this file also loads correctly in PowerShell 5.1.
  $mark = @(
    "########## ######## ",
    "    ###       _##^  ",
    "    ###       ####_ ",
    "    ###    _     ###",
    "    ###    #######^ "
  )
  [Console]::Error.WriteLine()
  for ($i = 0; $i -lt $mark.Length; $i++) {
    $row = $mark[$i].Replace('#', [char]0x2588).Replace('^', [char]0x2580).Replace('_', [char]0x2584)
    $label = if ($i -eq 1) { "     ${bold}T3 Code$reset" } elseif ($i -eq 2) { "     ${muted}CLI installer$reset" } else { "" }
    [Console]::Error.WriteLine("  $bold$row$reset$label")
  }
  [Console]::Error.WriteLine()
}
# PROCESSOR_ARCHITEW6432 bypasses WOW64 emulation; 5.1 hosts can lack RuntimeInformation's required .NET version.
$rawArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$arch = switch ($rawArch) {
  "AMD64" { "x64" }
  "ARM64" { "arm64" }
  default { Fail "unsupported architecture $rawArch" }
}

if ($DesktopPrerequisites) {
  if ($ListPresent -or $InstallAvalonTools -or $InstallClaudeCode -or $InstallCodex) {
    Install-WindowsPrerequisites
  }
  exit 0
}

Step "Finding your release..."
$channel = if ($env:T3CODE_CHANNEL) { $env:T3CODE_CHANNEL } else { "stable" }
$version = $env:T3CODE_VERSION
if (-not $version) {
  $tagPattern = switch ($channel) {
    "stable" { '^v\d+\.\d+\.\d+$' }
    "nightly" { '^v\d+\.\d+\.\d+-nightly\.\d+\.\d+$' }
    "preview" { '^v\d+\.\d+\.\d+-preview\.\d+\.\d+$' }
    default { Fail "T3CODE_CHANNEL must be stable, nightly, or preview" }
  }
  if ($channel -eq "stable") {
    # release.yml marks only plain stable releases latest. This is a github.com
    # page, so it is not cut off by a page of newer nightlies or the API quota.
    $release = Invoke-Retrying { Invoke-RestMethod -Uri "https://github.com/$repo/releases/latest" -Headers @{ "User-Agent" = "t3-install"; "Accept" = "application/json" } }
    $tag = ($release | Where-Object { $_.tag_name -match $tagPattern }).tag_name
  } else {
    $tag = $null
    for ($page = 1; -not $tag -and $page -le 10; $page++) {
      $releases = Invoke-Retrying { Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=100&page=$page" -Headers @{ "User-Agent" = "t3-install" } }
      $tag = ($releases | Where-Object { -not $_.draft -and $_.tag_name -match $tagPattern } | Select-Object -First 1).tag_name
      if (-not $releases) { break }
    }
  }
  if (-not $tag) { Fail "could not find a $channel release; set T3CODE_VERSION" }
  $version = $tag.Substring(1)
}
if ($version -match '-preview\.') {
  Write-Warning "t3 $version is a preview build. Preview builds are cut by maintainers from unreleased branches to exercise the release pipeline. They can be broken, receive no fixes, and are never offered as updates. Set T3CODE_CHANNEL=stable (the default) for a supported build."
  if ($channel -ne "preview" -and -not $env:T3CODE_VERSION) {
    Fail "refusing a preview build that was not explicitly requested"
  }
}

$stem = "t3-$version-win32-$arch"
$archive = "$stem.zip"
$versionsDir = Join-Path $t3Home "runtime\versions"
$targetDir = Join-Path $versionsDir $version
$marker = Join-Path $targetDir ".install-complete"

if ((Test-Path -LiteralPath (Join-Path $targetDir "t3.exe") -PathType Leaf) -and
    (Test-Path -LiteralPath $marker -PathType Leaf) -and ((Get-Content -LiteralPath $marker -Raw).Trim() -eq $version)) {
  Step "Version $version is already downloaded."
} else {
  New-Item -ItemType Directory -Force -Path $versionsDir | Out-Null
  $staging = Join-Path $versionsDir (".staging-" + [System.IO.Path]::GetRandomFileName())
  New-Item -ItemType Directory -Path $staging | Out-Null
  try {
    if ($interactive) { [Console]::Error.Write("`r$esc[2K") }
    [Console]::Error.WriteLine("  ${muted}Installing$reset T3 Code $bold$version$reset`n")
    Step "Downloading..."
    try {
      Fetch "$baseUrl/v$version/SHA256SUMS" (Join-Path $staging "SHA256SUMS")
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -eq 404) {
        Fail "t3 $version has no release archive for win32-$arch; releases before the self-contained CLI can only be installed with 'npm install -g t3@$version'"
      }
      throw
    }
    Fetch "$baseUrl/v$version/$archive" (Join-Path $staging $archive) -progress

    Step "Verifying the download..."

    $expected = (Get-Content (Join-Path $staging "SHA256SUMS") | Where-Object { $_ -match "\s\*?$([regex]::Escape($archive))$" } | Select-Object -First 1)
    if (-not $expected) { Fail "$archive is not listed in SHA256SUMS" }
    $expected = ($expected -split "\s+")[0].ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $staging $archive)).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { Fail "checksum mismatch for $archive" }

    Step "Extracting T3 Code..."
    # The archive module reads the global preference, not the caller's local scope.
    $savedProgress = $global:ProgressPreference
    try {
      $global:ProgressPreference = "SilentlyContinue"
      Expand-Archive -Path (Join-Path $staging $archive) -DestinationPath $staging -Force
    } finally { $global:ProgressPreference = $savedProgress }
    Get-ChildItem (Join-Path $staging $stem) | Move-Item -Destination $staging
    Remove-Item (Join-Path $staging $stem), (Join-Path $staging $archive), (Join-Path $staging "SHA256SUMS") -Recurse -Force

    & (Join-Path $staging "t3.exe") --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "the downloaded executable does not run" }
    Set-Content -Path (Join-Path $staging ".install-complete") -Value $version -NoNewline

    if (Test-Path $targetDir) { Remove-Item $targetDir -Recurse -Force }
    Move-Item $staging $targetDir
  } catch {
    if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
    throw
  }
}

Step "Setting up the t3 command..."
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$shim = Join-Path $binDir "t3.cmd"
# Replace only a shim that runs a version in this home; never the desktop app's or another t3.
if (Test-Path -LiteralPath $shim) {
  $existingTarget = ""
  # The shim is UTF-8 without a BOM; Windows PowerShell 5.1 reads files as ANSI by default.
  # Only a shim exactly as written here counts; a user's wrapper that also runs t3.exe does not.
  $existing = [System.IO.File]::ReadAllText($shim, [System.Text.Encoding]::UTF8)
  if ($existing -match '^@echo off\r?\n"([^"]+)" %\*\s*$') { $existingTarget = $Matches[1] }
  # Full paths, so a target like versions\..\other cannot pass as ours.
  $ownedPrefix = [System.IO.Path]::GetFullPath($versionsDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
  if ($existingTarget) { $existingTarget = [System.IO.Path]::GetFullPath($existingTarget) }
  # Exactly <version>\t3.exe, never another program inside a version.
  $owned = $existingTarget.StartsWith($ownedPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and
    ($existingTarget.Substring($ownedPrefix.Length) -match '^[^\\/]+\\t3\.exe$')
  if (-not $owned) {
    Fail "another t3 is already at $shim. Remove it and run this again, or run $(Join-Path $targetDir 't3.exe') directly."
  }
}
# UTF-8 without a BOM: cmd.exe reads the shim as-is, and ASCII would corrupt
# non-ASCII characters in the user's home path.
[System.IO.File]::WriteAllText($shim, "@echo off`r`n`"$(Join-Path $targetDir 't3.exe')`" %*", (New-Object System.Text.UTF8Encoding $false))
# Pruning keeps what this shim points at; a background service cannot see $binDir otherwise.
$launchers = Join-Path $t3Home "runtime\launchers"
$shimPath = (Resolve-Path -LiteralPath $shim).Path
if (-not ((Test-Path $launchers) -and ((Get-Content $launchers) -contains $shimPath))) {
  [System.IO.File]::AppendAllText($launchers, "$shimPath`r`n", (New-Object System.Text.UTF8Encoding $false))
}
if ($interactive) { [Console]::Error.Write("`r$esc[2K") }
[Console]::Error.WriteLine("  ${green}Installed T3 Code $version$reset`n")

if (-not ($NoPrerequisites -or $env:T3CODE_NO_PREREQUISITES -eq "1")) {
  Install-WindowsPrerequisites
}
if ($binDir.Contains(";")) {
  # PATH would split the folder at the `;`, so name the command in full instead.
  Write-Host "  Run ${bold}& '$($shim.Replace("'", "''"))'$reset to get started.`n"
} else {
  # Either side may end in a separator. Trim only here: a drive root keeps its `\` for Join-Path.
  $added = ($env:PATH -split ";" | ForEach-Object { $_.TrimEnd('\', '/') }) -notcontains $binDir.TrimEnd('\', '/')
  # `irm | iex` runs in the user's own session, so t3 works in this window right away.
  # Last, so it never shadows another t3.
  if ($added) { $env:Path = "$env:Path;$binDir" }
  # A t3 earlier on PATH runs instead, so name this one in full.
  $first = Get-Command t3 -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($first -and [System.IO.Path]::GetFullPath($first.Source) -ne [System.IO.Path]::GetFullPath($shimPath)) {
    Write-Host "  Another t3 at $($first.Source) runs first, so run ${bold}& '$($shim.Replace("'", "''"))'$reset to use this one.`n"
  } elseif ($added) {
    Write-Host "  Run ${bold}t3$reset to get started. For new windows, add $binDir to your PATH.`n"
  } else {
    Write-Host "  Run ${bold}t3$reset to use T3 Code here, or ${bold}t3 up$reset to use it from your other devices.`n"
  }
}
