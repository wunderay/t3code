import { assert, it } from "@effect/vitest";
import * as NodeSqlite from "node:sqlite";
import { idleDatabase, idleSandboxReader, idleWindow } from "./idleRestart.ts";

it("allows only the sign-in pipe reader to stay alive during an idle restart", () => {
  const reader = String.raw` /d /q /c "set /p _t3=<\\.\pipe\t3code-srt-00000000-0000-4000-8000-000000000001"`;
  assert.isTrue(idleSandboxReader.test(reader));
  assert.isFalse(idleSandboxReader.test(reader.replace("t3code-srt-", "provider-")));
  assert.isFalse(idleSandboxReader.test(reader + " & echo working"));
  assert.isFalse(idleSandboxReader.test(" /d /q /k"));
});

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
      CREATE TABLE orchestration_v2_projection_runs(status,run_id,payload_json);
      CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id,run_id,status);
      CREATE TABLE orchestration_v2_projection_provider_turns(status,provider_thread_id,run_attempt_id);
      CREATE TABLE orchestration_v2_projection_turn_items(thread_id,type,status);
      CREATE TABLE orchestration_v2_projection_provider_threads(thread_id,payload_json,provider_thread_id,provider_session_id);
      CREATE TABLE orchestration_v2_projection_provider_sessions(provider_session_id,thread_id,status);
      CREATE TABLE orchestration_v2_projection_provider_session_bindings(provider_session_id,thread_id);
      CREATE TABLE orchestration_v2_projection_threads(thread_id);
      CREATE TABLE orchestration_v2_projection_runtime_requests(status);
      CREATE TABLE orchestration_v2_thread_launch_workflows(status);
      CREATE TABLE projection_thread_sessions(thread_id,active_turn_id,status);
      CREATE TABLE projection_threads(thread_id,pending_approval_count,pending_user_input_count);
      CREATE TABLE workflow_runs(ended_at);
      CREATE TABLE scheduled_tasks(pending_outcome_thread_id,last_run_status);
    `);
    assert.isTrue(idleDatabase(db));
    for (const row of [
      "orchestration_v2_projection_runs VALUES('running',NULL,NULL)",
      "orchestration_v2_projection_runs VALUES('waiting',NULL,NULL)",
      "orchestration_v2_projection_runs VALUES('queued',NULL,'{}')",
      `orchestration_v2_projection_runs VALUES('queued',NULL,'{"queueHeld":false}')`,
      "orchestration_v2_projection_provider_turns VALUES('running',NULL,NULL)",
      "orchestration_v2_projection_runtime_requests VALUES('pending')",
      "orchestration_v2_thread_launch_workflows VALUES('starting')",
      "projection_thread_sessions VALUES('legacy','turn','ready')",
      "projection_threads VALUES('legacy',1,0)",
      "projection_threads VALUES('legacy',0,1)",
      "workflow_runs VALUES(NULL)",
      "scheduled_tasks VALUES(NULL,'running')",
    ]) {
      db.exec("BEGIN; INSERT INTO " + row);
      assert.isFalse(idleDatabase(db), row);
      db.exec("ROLLBACK");
    }
    db.exec(`
      INSERT INTO orchestration_v2_projection_threads VALUES('migrated');
      INSERT INTO projection_thread_sessions VALUES('migrated','old','running');
      INSERT INTO orchestration_v2_projection_runs VALUES('completed',NULL,NULL);
      INSERT INTO orchestration_v2_projection_provider_turns VALUES('failed',NULL,NULL);
      INSERT INTO orchestration_v2_projection_provider_sessions VALUES('s','migrated','ready');
      INSERT INTO orchestration_v2_projection_turn_items VALUES('migrated','dynamic_tool','running');
    `);
    assert.isFalse(idleDatabase(db), "a live tool can outlast its run");
    db.exec("UPDATE orchestration_v2_projection_turn_items SET status='completed'");
    assert.isTrue(idleDatabase(db), "settled turns and migrated history must not block a patch");
    db.exec(`
      INSERT INTO orchestration_v2_projection_provider_session_bindings VALUES('s','bound');
      INSERT INTO orchestration_v2_projection_turn_items VALUES('bound','command_execution','waiting');
    `);
    assert.isFalse(idleDatabase(db), "shared provider session");
    db.exec(`
      DELETE FROM orchestration_v2_projection_turn_items;
      INSERT INTO orchestration_v2_projection_provider_threads VALUES('bound','{"pendingBackgroundTasks":[{}]}','p','s');
    `);
    assert.isFalse(idleDatabase(db), "provider still owes a result");
    db.exec("UPDATE orchestration_v2_projection_provider_sessions SET status='stopped'");
    assert.isTrue(idleDatabase(db), "a stopped session cannot return a tool result");
    db.exec(`
      INSERT INTO orchestration_v2_projection_runs VALUES('queued','q','{"queueHeld":true}');
      INSERT INTO orchestration_v2_projection_runs VALUES('failed','r','{}');
      INSERT INTO orchestration_v2_projection_run_attempts VALUES('a','r','failed');
      INSERT INTO orchestration_v2_projection_provider_turns VALUES('running','p','a');
      UPDATE orchestration_v2_projection_provider_threads SET payload_json='{}';
    `);
    assert.isTrue(
      idleDatabase(db),
      "held input and a failed turn on a stopped session are dormant",
    );
    db.exec("UPDATE orchestration_v2_projection_provider_sessions SET status='ready'");
    assert.isFalse(idleDatabase(db), "a live session still owns its turn");
    db.exec("UPDATE orchestration_v2_projection_provider_sessions SET status='stopped'");
    db.exec("UPDATE orchestration_v2_projection_run_attempts SET status='running'");
    assert.isFalse(idleDatabase(db), "an unsettled attempt still blocks the restart");
  } finally {
    db.close();
  }
});
