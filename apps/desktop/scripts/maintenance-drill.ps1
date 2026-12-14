# Sends a harmless task through the maintenance agent's error path: the agent starts in a new
# worktree, does the task, and T3 Code restarts when it reports success. Run with T3 Code open.
param(
  [string]$Task,
  [string]$UserData = (Join-Path $env:APPDATA 't3code-v2')
)
$ErrorActionPreference = 'Stop'
if (-not $Task) {
  $Task = @'
1. Read T3 Code's version from projects/t3code/apps/desktop/package.json and the name of the newest file in T3 Code's logs folder.
2. Compute the sum of the integers from 1 to 100 and the SHA-256 hash of the version string.
3. Write the version, the log file name, the sum and the hash to agents/scratch/maintenance-drill.md in your worktree, one per line.
4. Edit that file: add a last line "Edited by the maintenance drill."
5. Read the file back and check all five lines are there. Report fixed true only if they are.
'@
}
$dir = Join-Path $UserData 'repairs'
if (-not (Test-Path -LiteralPath $dir)) { throw "T3 Code's maintenance folder was not found: $dir" }
$json = @{ task = $Task } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $dir 'drill.json'), $json, (New-Object Text.UTF8Encoding $false))
'Drill queued. T3 Code picks it up within 10 seconds; the Maintenance agent panel shows the run.'
