import type * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeServices from "@effect/platform-node/NodeServices";

export function idleDatabase(db: NodeSqlite.DatabaseSync) {
  try {
    return !db
      .prepare(
        `SELECT 1 WHERE
        EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE completed_at IS NULL)
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE completed_at IS NULL)
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status NOT IN ('resolved','cancelled','expired','rejected'))
        OR EXISTS (SELECT 1 FROM orchestration_v2_thread_launch_workflows WHERE status NOT IN ('completed','failed','cancelled'))
        OR EXISTS (SELECT 1 FROM projection_thread_sessions WHERE active_turn_id IS NOT NULL OR status IN ('starting','running'))
        OR EXISTS (SELECT 1 FROM projection_threads WHERE pending_approval_count > 0 OR pending_user_input_count > 0)
        OR EXISTS (SELECT 1 FROM workflow_runs WHERE ended_at IS NULL)
        OR EXISTS (SELECT 1 FROM scheduled_tasks WHERE pending_outcome_thread_id IS NOT NULL OR last_run_status = 'running')`,
      )
      .get();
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

// A terminal shell or an unknown T3 child may be doing work outside the run database.
export async function idleProcesses() {
  const script = String.raw`
$ErrorActionPreference='Stop'
$root=${process.pid}
$exe=(Get-Process -Id $root).ProcessName + '.exe'
if($exe -eq 'node.exe'){$exe=''}
$parents=@($root)
while($parents.Count){
  $filter=($parents | ForEach-Object {"ParentProcessId=$_"}) -join " OR "
  $children=@(Get-CimInstance Win32_Process -Filter $filter -Property Name,ProcessId | Where-Object {$_.ProcessId -ne $PID})
  if($children | Where-Object {$_.Name -notin @($exe,'t3-resource-monitor.exe','conhost.exe')}){exit 1}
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
