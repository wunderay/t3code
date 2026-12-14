import { assert, describe, it } from "@effect/vitest";
import * as NodeSqlite from "node:sqlite";
import {
  previousFailure,
  sandboxFailure,
  recentRepairs,
  sandboxSummary,
  actionable,
  watch,
  type Incident,
} from "./repair.ts";
import { classify } from "./repairReason.ts";

describe("on-device repair", () => {
  it("keeps overlapping Windows launch signatures without assigning them to the turn", () => {
    const at = 1797153204391;
    const span = (message: string, delta = -60000) =>
      JSON.stringify({
        name: "ThreadIsolation.windowsCommand",
        endTimeUnixNano: String(at + delta) + "000000",
        exit: { _tag: "Failure", cause: "ThreadIsolationError: srt-win: " + message },
      });
    const changed = span(
      "grant 'private': file_id changed since prior grant — path was substituted (refusing)",
    );
    const locked = span("error: init lock private/.acl-init.lock not acquired within 60000ms");
    assert.deepEqual(sandboxFailure(changed, at), { kind: "file-changed" });
    assert.deepEqual(sandboxFailure(locked, at), { kind: "lock-timeout" });
    const config = span(
      String.raw`grant 'private\.codex\config.toml': 'private\.codex\config.toml': file_id changed since prior grant`,
    );
    assert.deepEqual(sandboxFailure(config.replaceAll(".codex", "project"), at), {
      kind: "file-changed",
    });
    const sandbox = sandboxFailure([locked, changed, config, locked].join("\n"), at)!;
    assert.deepEqual(sandbox, { kind: "file-changed", ownerConfig: true, lockTimeout: true });
    assert.include(sandboxSummary(sandbox)!, "config.toml");
    assert.isUndefined(sandboxFailure(changed, at + 300000));
    assert.isUndefined(sandboxFailure(locked, at - 70000));
    assert.isUndefined(sandboxFailure(changed.replace("windowsCommand", "other"), at));
  });
  it("restores one outcome per attempt, skipping torn lines and marking unfinished work", () => {
    const data = {
      timeMs: 1000,
      event: { target: "session", reason: "unknown" },
      attempt: "1000-1",
    };
    const rows = [
      { ...data, agent: "started" },
      { ...data, agent: "failed", reason: "private" },
      { ...data, attempt: "1000-2", agent: "started" },
    ];
    const history = recentRepairs(rows.map((x) => JSON.stringify(x)).join("\n") + "\n{");
    assert.deepEqual(
      history.map((x) => x.state),
      ["interrupted", "failed"],
    );
    assert.notInclude(JSON.stringify(history), "private");
  });
  it("only watches new failures and links command results after a failure", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE orchestration_events(sequence INTEGER PRIMARY KEY,occurred_at TEXT,event_type TEXT,payload_json TEXT)",
    );
    const add = (type: string, status: string, exitCode?: number) =>
      db
        .prepare(
          "INSERT INTO orchestration_events(occurred_at,event_type,payload_json) VALUES('now','turn-item.updated',?)",
        )
        .run(
          JSON.stringify({
            type,
            status,
            id: "item",
            providerTurnId: "provider-turn:provider:codex:private",
            failure: { message: "Bad Request 400 secret" },
            exitCode,
          }),
        );
    add("error", "failed");
    const drain = watch(db),
      issues: Incident[] = [],
      late: unknown[] = [];
    const read = () =>
      drain(
        (x) => issues.push(x),
        (x) => late.push(x),
      );
    add("compaction", "completed");
    add("command_execution", "failed");
    add("error", "failed");
    read();
    add("command_execution", "completed", 0);
    read();
    read();
    assert.deepEqual(issues, [
      { target: "codex", reason: "400", recentCompaction: true, unconfirmedCommand: true },
    ]);
    assert.deepEqual(late, [{ at: "now", failedAt: "now", exitCode: 0, sequence: 5 }]);
    db.close();
  });
  it("sends T3 defects to the agent but not limits, sign-in or network failures", () => {
    const fixable = (message: string) =>
      actionable({ target: "provider", reason: classify(message) });
    for (const message of ["unknown", "permission denied", "interrupted unexpectedly"])
      assert.isTrue(fixable(message), message);
    for (const message of ["401", "429", "usage limit", "Network timeout", "offline"])
      assert.isFalse(fixable(message), message);
    assert.isTrue(actionable({ target: "session", reason: "connection" }));
    assert.isTrue(actionable({ target: "backend", reason: "startup" }));
  });
  it("recovers a pre-turn Codex failure and correlates the nearby sandbox rollback", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE orchestration_events(sequence INTEGER PRIMARY KEY,occurred_at TEXT,event_type TEXT,payload_json TEXT)",
    );
    db.prepare("INSERT INTO orchestration_events VALUES(1,'now','turn-item.updated',?)").run(
      JSON.stringify({
        type: "error",
        status: "failed",
        providerTurnId: null,
        failure: {
          class: "provider_error",
          message: "Codex app-server was retired and accepts no new work.",
        },
      }),
    );
    const missed = previousFailure(db);
    assert.equal(missed?.event.target, "codex");
    assert.equal(missed?.event.reason, "codex-retired");
    const log = JSON.stringify({
      name: "CodexAdapterV2.resumeThread",
      endTimeUnixNano: "1797153204387953500",
      exit: {
        cause: "srt-win: error: per-exec deny: 3 of 6 path(s) could not be stamped; rolled back",
      },
    });
    assert.deepEqual(sandboxFailure(log, 1797153204391), { failed: 3, total: 6 });
    assert.isUndefined(sandboxFailure(log, 1797153214391));
    db.close();
  });
});
