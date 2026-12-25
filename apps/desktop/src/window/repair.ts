import { classify } from "./repairReason.ts";
import type { RepairActivity } from "@t3tools/contracts/ipc";
import type * as NodeSqlite from "node:sqlite";
const targets = ["renderer", "session", "codex", "claude", "provider", "backend"] as const;
const reasons =
  /^(?:runtime|internal|unknown|codex-retired|sandbox-deny|usage-limit|authentication|permissions|connection|startup|[45][0-9]{2})$/u;

export type Incident = {
  target: (typeof targets)[number];
  reason: string;
  sandbox?:
    | { failed: number; total: number }
    | { kind: "file-changed"; ownerConfig?: boolean; lockTimeout?: boolean }
    | { kind: "lock-timeout" };
  recentCompaction?: boolean;
  unconfirmedCommand?: boolean;
};
// Usage limits, sign-in and network errors are not T3 defects; an agent run cannot fix them.
export function actionable({ target, reason }: Incident) {
  return (
    target === "backend" ||
    target === "session" ||
    !/^(?:usage-limit|authentication|connection|[45][0-9]{2})$/u.test(reason)
  );
}
// Only fetch error metadata and command outcomes. A late result can arrive after the run listener closes.
export function watch(db: NodeSqlite.DatabaseSync, resumeAfter?: number) {
  const last = db.prepare("SELECT COALESCE(MAX(sequence),0) AS n FROM orchestration_events");
  let cursor = resumeAfter ?? Number(last.get()?.n);
  const read = db.prepare(`
  SELECT sequence,occurred_at, json_extract(payload_json,'$.type') AS kind,
    json_extract(payload_json,'$.providerTurnId') AS turn,
    json_extract(payload_json,'$.id') AS id,
    json_extract(payload_json,'$.status') AS status,
    json_extract(payload_json,'$.title')='Provider session failed to open' AS opening,
    json_extract(payload_json,'$.failure.class') AS category,
    json_extract(payload_json,'$.failure.message') AS message,
    json_extract(payload_json,'$.exitCode') AS code
  FROM orchestration_events WHERE sequence>? AND sequence<=? AND event_type='turn-item.updated'
    AND json_extract(payload_json,'$.type') IN ('error','command_execution','compaction')
  ORDER BY sequence`);
  const pending = new Map<string, { turn: string; at: string }>();
  const compacted = new Set<string>();
  return (
    record: (event: Incident, details: Record<string, unknown>) => void,
    late: (details: Record<string, unknown>) => void,
  ) => {
    const end = Number(last.get()?.n);
    if (end === cursor) return;
    for (const row of read.all(cursor, end)) {
      cursor = Number(row.sequence);
      const turn = String(row.turn),
        id = String(row.id),
        at = String(row.occurred_at);
      if (row.kind === "compaction" && row.status === "completed") {
        if (compacted.size >= 64) compacted.delete(compacted.values().next().value!);
        compacted.add(turn);
      }
      if (row.kind === "command_execution") {
        if (row.status === "failed" && row.code == null) {
          if (pending.size >= 64) pending.delete(pending.keys().next().value!);
          pending.set(id, { turn, at });
        } else if (row.code != null && pending.get(id)?.turn === turn) {
          late({ at, failedAt: pending.get(id)?.at, exitCode: row.code, sequence: cursor });
          pending.delete(id);
        }
      }
      if (row.kind !== "error" || row.status !== "failed") continue;
      const reason = classify(String(row.message), String(row.category));
      const target =
        reason === "codex-retired"
          ? "codex"
          : row.opening
            ? "session"
            : turn.startsWith("provider-turn:provider:codex:")
              ? "codex"
              : turn.startsWith("provider-turn:provider:claude:")
                ? "claude"
                : "provider";
      const unmatched = [...pending.values()].filter((x) => x.turn === turn);
      record(
        {
          target,
          reason,
          recentCompaction: compacted.delete(turn),
          unconfirmedCommand: unmatched.length > 0,
        },
        {
          at,
          sequence: cursor,
          pendingSince: unmatched.map((x) => x.at),
          message: String(row.message ?? "").slice(0, 2000),
        },
      );
    }
    cursor = end;
  };
}
// Only the local event sequence crosses this boundary. Neither stream IDs nor provider payloads go to the model.
export function trace(db: NodeSqlite.DatabaseSync, sequence: number, limit = 16) {
  const rows = db
    .prepare(`
    WITH fault AS (
      SELECT stream_id,occurred_at,json_extract(payload_json,'$.providerTurnId') AS turn,
             json_extract(payload_json,'$.runId') AS run
      FROM orchestration_events WHERE sequence=? AND event_type='turn-item.updated'
    )
    SELECT CAST(ROUND((julianday(e.occurred_at)-julianday(f.occurred_at))*86400000) AS INTEGER) AS deltaMs,
      CASE e.event_type WHEN 'provider-turn.updated' THEN 'provider'
        WHEN 'run-attempt.updated' THEN 'attempt'
        ELSE json_extract(e.payload_json,'$.type') END AS kind,
      json_extract(e.payload_json,'$.status') AS status,
      json_extract(e.payload_json,'$.exitCode') AS exitCode,
      json_extract(e.payload_json,'$.tokenUsage.usedTokens') AS used,
      json_extract(e.payload_json,'$.tokenUsage.maxTokens') AS capacity,
      json_extract(e.payload_json,'$.failure.class') AS category,
      json_extract(e.payload_json,'$.model') AS model
    FROM orchestration_events e JOIN fault f ON e.stream_id=f.stream_id
    WHERE e.sequence BETWEEN ?-4096 AND ?+512 AND (
      (e.event_type='provider-turn.updated' AND json_extract(e.payload_json,'$.id')=f.turn)
      OR (e.event_type='turn-item.updated' AND json_extract(e.payload_json,'$.runId')=f.run
        AND json_extract(e.payload_json,'$.type') IN ('command_execution','compaction','file_change','error','dynamic_tool','todo_list','web_search','checkpoint'))
      OR (e.event_type='run-attempt.updated' AND json_extract(e.payload_json,'$.runId')=f.run))
    ORDER BY e.sequence DESC LIMIT ?`)
    .all(sequence, sequence, sequence, limit);
  return rows.reverse().map((row) => ({
    deltaMs: row.deltaMs,
    kind: row.kind,
    status: /^(running|failed|completed|interrupted|cancelled|starting)$/u.test(String(row.status))
      ? row.status
      : undefined,
    exitCode: typeof row.exitCode === "number" ? row.exitCode : undefined,
    used: typeof row.used === "number" ? row.used : undefined,
    capacity: typeof row.capacity === "number" ? row.capacity : undefined,
    category:
      /^(provider_error|usage_limit|transport|authentication|invalid_request|context_length|unknown)$/u.test(
        String(row.category),
      )
        ? row.category
        : undefined,
    model:
      typeof row.model === "string" &&
      /^(gpt-|claude-|gemini-|grok-|o[134]-)[a-z0-9.-]{1,64}$/iu.test(row.model)
        ? row.model
        : undefined,
  }));
}

export function previousFailure(db: NodeSqlite.DatabaseSync) {
  const sequence = db
    .prepare(`SELECT sequence FROM orchestration_events WHERE event_type='turn-item.updated'
    AND json_extract(payload_json,'$.type')='error' AND json_extract(payload_json,'$.status')='failed' ORDER BY sequence DESC LIMIT 1`)
    .get()?.sequence;
  if (typeof sequence !== "number") return;
  let last: { event: Incident; details: Record<string, unknown> } | undefined;
  watch(db, sequence - 1)(
    (event, details) => {
      if (details.sequence === sequence && event.reason !== "user-cancelled")
        last = { event, details };
    },
    () => {},
  );
  return last;
}

export function sandboxFailure(log: string, atMs: number) {
  let rollback: Incident["sandbox"];
  let changed = false;
  let ownerConfig = false;
  let lockTimeout = false;
  for (const line of log.split("\n")) {
    if (!line.includes("srt-win:")) continue;
    try {
      const { name, endTimeUnixNano, exit } = JSON.parse(line);
      const age = atMs - Math.floor(Number(endTimeUnixNano) / 1e6);
      if (!Number.isFinite(age) || age < -1500 || age > 180000 || typeof exit?.cause !== "string")
        continue;
      const cause = exit.cause;
      const match = cause.match(
        /per-exec deny: (\d+) of (\d+) path\(s\) could not be stamped; rolled back/u,
      );
      if (age <= 1500 && /^CodexAdapter(?:V2)?\./u.test(name) && match)
        rollback = { failed: Number(match[1]), total: Number(match[2]) };
      if (
        name === "ThreadIsolation.windowsCommand" &&
        exit._tag === "Failure" &&
        cause.includes("srt-win:")
      ) {
        if (cause.includes("file_id changed since prior grant")) {
          changed = true;
          ownerConfig ||=
            /[\\/]\.codex[\\/]config\.toml': file_id changed since prior grant/iu.test(cause);
        }
        lockTimeout ||= /\.acl-init\.lock not acquired within \d+ms/u.test(cause);
      }
    } catch {
      // The server can still be appending the last span.
    }
  }
  if (changed)
    return {
      kind: "file-changed" as const,
      ...(ownerConfig && { ownerConfig }),
      ...(lockTimeout && { lockTimeout }),
    };
  if (lockTimeout) return { kind: "lock-timeout" as const };
  return rollback;
}

export function sandboxSummary(sandbox: Incident["sandbox"]) {
  if (!sandbox) return;
  if ("kind" in sandbox) {
    const findings = ["Nearby Windows sandbox failures may belong to other turns."];
    if (sandbox.kind === "file-changed")
      findings.push(
        sandbox.ownerConfig
          ? "The owner's Codex config.toml has a different file ID than the earlier permission grant. Check for a replaced configuration file."
          : "A file ID changed since an earlier permission grant. Check for replaced files or folders.",
      );
    if (sandbox.kind === "lock-timeout" || sandbox.lockTimeout)
      findings.push(
        "A launch timed out waiting for the permission lock. Let other sandbox launches finish before retrying.",
      );
    return findings.join(" ");
  }
  if (Number.isSafeInteger(sandbox.failed) && Number.isSafeInteger(sandbox.total))
    return `Windows rolled back sandbox restrictions when ${sandbox.failed} of ${sandbox.total} paths failed.`;
}

export function incidentLabel({ target, reason }: Incident) {
  if (reason === "codex-retired") return "Codex stopped before the turn started";
  if (target === "session") return "Provider session failed to open";
  if (target === "backend") return "T3 server failed to start";
  return target + " · " + reason;
}

export const outcomes = {
  running: "The maintenance agent is working on it.",
  fixed: "Fixed. The repair applies when T3 restarts.",
  "not-fixed": "The agent could not fix this. See its report.",
  failed: "The maintenance agent could not run. See its report.",
  stopped: "Stopped.",
  interrupted: "Interrupted when T3 closed.",
  skipped: "Not a T3 defect, or the agent is off or used up for this launch.",
};
export type Outcome = keyof typeof outcomes;

export function recentRepairs(journal: string) {
  const recent: RepairActivity[] = [];
  for (const line of journal.split("\n").reverse()) {
    try {
      const { timeMs, attempt, event, agent, summary } = JSON.parse(line);
      if (
        typeof attempt !== "string" ||
        !/^\d{1,13}-\d+$/u.test(attempt) ||
        !Number.isSafeInteger(timeMs) ||
        Math.abs(timeMs) > 8640000000000000 ||
        !event ||
        !targets.includes(event.target) ||
        typeof event.reason !== "string" ||
        !reasons.test(event.reason) ||
        recent.some((item) => item.attempt === attempt)
      )
        continue;
      const state: Outcome = agent === "started" ? "interrupted" : agent;
      if (typeof state !== "string" || !Object.hasOwn(outcomes, state) || state === "running")
        continue;
      const evidence = sandboxSummary(event.sandbox);
      recent.push({
        attempt,
        timeMs,
        label: incidentLabel(event),
        state,
        message: typeof summary === "string" && summary ? summary.slice(0, 600) : outcomes[state],
        ...(evidence ? { evidence } : {}),
      });
      if (recent.length === 5) break;
    } catch {
      // Ignore a partial journal entry after an interrupted write.
    }
  }
  return recent;
}
