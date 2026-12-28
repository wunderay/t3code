import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";

export function idleDatabase(db: NodeSqlite.DatabaseSync) {
  try {
    // Like server restart recovery, include background work after a turn settles. Stopped
    // sessions can retain open-looking history but no longer own a live tool.
    return !db
      .prepare(
        `WITH background AS (
          SELECT thread_id FROM orchestration_v2_projection_turn_items
          WHERE type IN ('command_execution', 'dynamic_tool', 'subagent')
            AND status IN ('pending', 'running', 'waiting')
          UNION ALL
          SELECT thread_id FROM orchestration_v2_projection_provider_threads
          WHERE CASE WHEN json_valid(payload_json)
            THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
            ELSE 0 END
        )
        SELECT 1 WHERE
        EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
          WHERE status IN ('preparing', 'starting', 'running', 'waiting')
            OR (status = 'queued' AND json_type(payload_json, '$.queueHeld') IS NOT 'true'))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns t
          WHERE t.status IN ('pending', 'running') AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_run_attempts a
            JOIN orchestration_v2_projection_runs r ON r.run_id = a.run_id
            JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = t.provider_thread_id
            JOIN orchestration_v2_projection_provider_sessions s ON s.provider_session_id = p.provider_session_id
            WHERE a.attempt_id = t.run_attempt_id AND a.status = 'failed'
              AND r.status = 'failed' AND s.status IN ('stopped', 'error')))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_sessions s
          LEFT JOIN orchestration_v2_projection_provider_session_bindings b
            ON b.provider_session_id = s.provider_session_id
          WHERE s.status NOT IN ('stopped', 'error')
            AND COALESCE(b.thread_id, s.thread_id) IN (SELECT thread_id FROM background))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status NOT IN ('resolved','cancelled','expired','rejected'))
        OR EXISTS (SELECT 1 FROM orchestration_v2_thread_launch_workflows WHERE status NOT IN ('completed','failed','cancelled'))
        OR EXISTS (SELECT 1 FROM projection_thread_sessions legacy
          WHERE (active_turn_id IS NOT NULL OR status IN ('starting','running'))
            AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.thread_id = legacy.thread_id))
        OR EXISTS (SELECT 1 FROM projection_threads legacy
          WHERE (pending_approval_count > 0 OR pending_user_input_count > 0)
            AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.thread_id = legacy.thread_id))
        OR EXISTS (SELECT 1 FROM workflow_runs WHERE ended_at IS NULL)
        OR EXISTS (SELECT 1 FROM scheduled_tasks WHERE pending_outcome_thread_id IS NOT NULL OR last_run_status = 'running')`,
      )
      .get();
  } catch {
    return false;
  }
}

export function idleServer(database: string) {
  try {
    using db = new NodeSqlite.DatabaseSync(database, { readOnly: true, timeout: 25 });
    return idleDatabase(db);
  } catch {
    return false;
  }
}

export function idleWindow() {
  let pending: string | undefined;
  let since = 0;
  let last = 0;
  return (candidate: string | undefined, now: number) => {
    // A sleeping machine or an unresponsive renderer cannot establish continuous idle time.
    if (!candidate || candidate !== pending || now - last > 25000 || now < last) since = now;
    pending = candidate;
    last = now;
    return !!candidate && now - since >= 60000;
  };
}

// Only the empty-pipe reader from windowsSandboxSignIn.ts. A normal exec must block restart.
export const idleSandboxReader =
  / \/d \/q \/c "set \/p _t3=<\\\\\.\\pipe\\t3code-srt-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$/i;

// A terminal shell or an unknown T3 child may be doing work outside the run database.
export async function idleProcesses() {
  const script = String.raw`
$ErrorActionPreference='Stop'
$root=${process.pid}
$exe=(Get-Process -Id $root).ProcessName + '.exe'
if($exe -eq 'node.exe'){$exe=''}
$cmd=Join-Path $env:SystemRoot 'System32\cmd.exe'
$servers=@()
$expected=@{}
$parents=@($root)
while($parents.Count){
  $filter=($parents | ForEach-Object {"ParentProcessId=$_"}) -join " OR "
  $children=@(Get-CimInstance Win32_Process -Filter $filter -Property Name,ProcessId,ParentProcessId | Where-Object {$_.ProcessId -ne $PID})
  foreach($child in $children){
    if($child.Name -in @($exe,'t3-resource-monitor.exe','conhost.exe')){continue}
    # The idle broker has one restricted runner and one cmd. Keep checking all descendants.
    if($expected[$child.ParentProcessId] -eq $child.Name){
      $expected.Remove($child.ParentProcessId)
      if($child.Name -eq 'srt-win.exe'){$expected[$child.ProcessId]='cmd.exe'}
      continue
    }
    if($child.Name -eq 'srt-win.exe' -and $child.ParentProcessId -in $servers){
      $broker=Get-CimInstance Win32_Process -Filter "ProcessId=$($child.ProcessId)" -Property ExecutablePath,CommandLine
      $program=$broker.ExecutablePath
      if($program -match '\\vendor\\srt-win\\(x64|arm64)\\srt-win\.exe$'){
        $prefix='^"?'+[regex]::Escape($program)+'"? exec --quiet -- "?'+[regex]::Escape($cmd)+'"?'
        if($broker.CommandLine -match ($prefix+'${idleSandboxReader.source}')){
          $expected[$child.ProcessId]='srt-win.exe'
          continue
        }
      }
    }
    # threadIsolation.hold owns this exact input pipe. Still inspect its descendants.
    if($child.Name -eq 'cmd.exe' -and $child.ParentProcessId -in $servers){
      $hold=Get-CimInstance Win32_Process -Filter "ProcessId=$($child.ProcessId)" -Property ExecutablePath,CommandLine
      if($hold.ExecutablePath -eq $cmd -and $hold.CommandLine -in @("$cmd /d /q /k", ('"'+$cmd+'" /d /q /k'))){continue}
    }
    exit 1
  }
  $servers=@($children | Where-Object {$_.Name -eq $exe} | ForEach-Object {$_.ProcessId})
  $parents=@($children | ForEach-Object {$_.ProcessId})
  $exe=''
}
exit 0`;
  return Effect.runPromise(
    ChildProcess.make(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { cwd: "C:\\Windows\\System32", windowsHide: true, stdin: "ignore", stderr: "ignore" },
    ).pipe(
      (command) =>
        Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
          spawner.exitCode(command),
        ),
      Effect.map((code) => Number(code) === 0),
      Effect.timeout("8 seconds"),
      Effect.provide(NodeServices.layer),
      Effect.orElseSucceed(() => false),
    ),
  );
}
