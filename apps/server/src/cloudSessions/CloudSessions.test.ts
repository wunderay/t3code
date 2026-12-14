import { assert, it } from "@effect/vitest";

import { claudeStatus } from "./CloudSessions.ts";

it("reads a Claude session's state from its metadata", () => {
  const reply = (session: object) => JSON.stringify({ session });
  assert.equal(claudeStatus(reply({ status: "active", worker_status: "running" })), "running");
  assert.equal(claudeStatus(reply({ status: "active", worker_status: "idle" })), "finished");
  assert.equal(claudeStatus(reply({ status: "archived", worker_status: "idle" })), "archived");
  assert.equal(claudeStatus(reply({ status: "failed" })), "failed");
  assert.equal(claudeStatus("not json"), "unknown");
});
