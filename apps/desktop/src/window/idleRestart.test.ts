import { assert, it } from "@effect/vitest";
import * as NodeSqlite from "node:sqlite";
import { idleDatabase, idleWindow } from "./idleRestart.ts";

it("requires a fresh minute for the same ready update after activity or sleep", () => {
  const ready = idleWindow();
  for (let t = 0; t < 60000; t += 10000) assert.isFalse(ready("a", t));
  assert.isTrue(ready("a", 60000));
  assert.isFalse(ready(undefined, 61000));
  assert.isFalse(ready("a", 62000));
  for (let t = 72000; t < 122000; t += 10000) assert.isFalse(ready("a", t));
  assert.isFalse(ready("b", 122000));
  assert.isFalse(ready("b", 222000));
});

it("blocks unknown state, active work and unanswered requests", () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    assert.isFalse(idleDatabase(db));
    db.exec(`
      CREATE TABLE orchestration_v2_projection_runs(completed_at);
      CREATE TABLE orchestration_v2_projection_provider_turns(completed_at);
      CREATE TABLE orchestration_v2_projection_runtime_requests(status);
      CREATE TABLE orchestration_v2_thread_launch_workflows(status);
      CREATE TABLE projection_thread_sessions(active_turn_id,status);
      CREATE TABLE projection_threads(pending_approval_count,pending_user_input_count);
      CREATE TABLE workflow_runs(ended_at);
      CREATE TABLE scheduled_tasks(pending_outcome_thread_id,last_run_status);
    `);
    assert.isTrue(idleDatabase(db));
    for (const row of [
      "orchestration_v2_projection_runs VALUES(NULL)",
      "orchestration_v2_projection_provider_turns VALUES(NULL)",
      "orchestration_v2_projection_runtime_requests VALUES('pending')",
      "orchestration_v2_thread_launch_workflows VALUES('starting')",
      "projection_thread_sessions VALUES('turn','ready')",
      "projection_threads VALUES(1,0)",
      "projection_threads VALUES(0,1)",
      "workflow_runs VALUES(NULL)",
      "scheduled_tasks VALUES(NULL,'running')",
    ]) {
      db.exec("BEGIN; INSERT INTO " + row);
      assert.isFalse(idleDatabase(db), row);
      db.exec("ROLLBACK");
    }
  } finally {
    db.close();
  }
});
