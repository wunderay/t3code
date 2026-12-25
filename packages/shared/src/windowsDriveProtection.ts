import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export function driveRoots(paths: readonly string[]) {
  return [
    ...new Set(
      paths
        .filter((path) => /^[a-z]:[\\/]$/iu.test(path))
        .map((path) => path[0]!.toUpperCase() + ":\\"),
    ),
  ];
}

export function driveScript(roots: readonly string[], repair: boolean, account?: string) {
  const letters = driveRoots(roots);
  if (!letters.length || letters.length !== roots.length || letters.some((root) => root === "C:\\"))
    throw Error("Expected non-system drive roots.");
  if (account !== undefined && !/^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/u.test(account))
    throw Error("Invalid sandbox account.");
  // Never execute an app-owned binary or script file from the elevated process.
  return String.raw`
$ErrorActionPreference='Stop'
$roots=@('${letters.join("','")}')
$repair=$${repair}
$expected='${account ?? ""}'
try {
  $sid=([Security.Principal.NTAccount]::new($env:COMPUTERNAME,'srt-sandbox')).Translate([Security.Principal.SecurityIdentifier])
  $group=([Security.Principal.NTAccount]::new($env:COMPUTERNAME,'sandbox-runtime-users')).Translate([Security.Principal.SecurityIdentifier])
  if($expected -and $sid.Value -ne $expected){throw 'Sandbox identity changed.'}
  $env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
  $members=@(Get-LocalGroupMember -SID $group)
  if($members.Count -ne 1 -or $members[0].SID.Value -ne $sid.Value){throw 'Unexpected sandbox group membership.'}
  function Test-Block($acl) {
    foreach($rule in $acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier])){
      if($rule.IdentityReference.Value -eq $group.Value -and $rule.AccessControlType -eq 'Deny' -and
         $rule.InheritanceFlags -eq 3 -and $rule.PropagationFlags -eq 0 -and
         ($rule.FileSystemRights -band 2032127) -eq 2032127){return $true}
    }
    return $false
  }
  $missing=@()
  foreach($root in $roots){
    $drive=[IO.DriveInfo]::new($root)
    if($root -eq ($env:SystemDrive+'\') -or !$drive.IsReady -or $drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS'){
      Write-Output ($root+' requires a mounted non-system NTFS drive.');exit 2
    }
    if(!(Test-Block ([IO.Directory]::GetAccessControl($root)))){$missing+=$root}
  }
  if($missing.Count -and !$repair){Write-Output ('Missing sandbox protection on '+($missing -join ', '));exit 3}
  foreach($root in $missing){
    $acl=[IO.Directory]::GetAccessControl($root)
    $rule=[Security.AccessControl.FileSystemAccessRule]::new($group,'FullControl','ContainerInherit,ObjectInherit','None','Deny')
    $acl.AddAccessRule($rule)
    [IO.Directory]::SetAccessControl($root,$acl)
    if(!(Test-Block ([IO.Directory]::GetAccessControl($root)))){throw 'Verification failed.'}
  }
  Write-Output 'verified'
} catch {Write-Output 'Could not verify the Windows sandbox account or drive permissions.';exit 4}
`;
}

const shell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
class DriveProtectionError extends Schema.TaggedError<DriveProtectionError>()(
  "DriveProtectionError",
  { message: Schema.String },
) {}
const check = Effect.fn("DriveProtection.check")(function* (
  roots: readonly string[],
  repair: boolean,
  account?: string,
) {
  const encode = (script: string) => Buffer.from(script, "utf16le").toString("base64");
  const script = yield* Effect.try({
    try: () => driveScript(roots, repair, account),
    catch: () => new DriveProtectionError({ message: "Invalid blocked drive or sandbox account." }),
  });
  const command = repair
    ? `$ErrorActionPreference='Stop';try{$p=Start-Process -FilePath '${shell}' -WorkingDirectory 'C:\\Windows\\System32' -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(script)}' -Verb RunAs -WindowStyle Hidden -PassThru -Wait;exit $p.ExitCode}catch{exit 5}`
    : script;

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      shell,
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encode(command)],
      { cwd: "C:\\Windows\\System32", windowsHide: true, stdin: "ignore", stderr: "ignore" },
    ),
  );
  const [output, code] = yield* Effect.all(
    [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
    { concurrency: 2 },
  );
  if (Number(code) !== 0 || (!repair && output.trim() !== "verified"))
    return yield* new DriveProtectionError({
      message:
        Number(code) === 5
          ? "Windows approval was cancelled."
          : output.trim() || "Drive protection could not be verified.",
    });
}, Effect.scoped);
export function checkDrives(roots: readonly string[], repair = false, account?: string) {
  if (!roots.length) return Effect.void;
  const verify = check(roots, false, account).pipe(Effect.timeout("15 seconds"));
  return repair ? check(roots, true, account).pipe(Effect.andThen(verify)) : verify;
}
