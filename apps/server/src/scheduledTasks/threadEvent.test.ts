import { RunId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { threadEventOccurrence } from "./threadEvent.ts";

const at = DateTime.makeUnsafe("2026-07-01T09:00:00.000Z");
const quiet = {
  activityRunStatus: null,
  archivedAt: null,
  latestRunId: RunId.make("run:1"),
  pendingBackgroundTasks: [],
  pendingRuntimeRequest: null,
  settledAt: null,
  settledOverride: null,
  status: "completed",
} as const;
const asking = {
  ...quiet,
  pendingRuntimeRequest: {
    id: RuntimeRequestId.make("request:1"),
    kind: "user_input",
    createdAt: at,
  },
} as const;

it.each([
  ["idle", "a finished thread", quiet, "run:1"],
  ["idle", "a running thread", { ...quiet, activityRunStatus: "running" }, null],
  ["idle", "a thread that waits for an answer", asking, null],
  ["settled", "an open thread", quiet, null],
  ["settled", "a settled thread", { ...quiet, settledAt: at, settledOverride: "settled" }, at],
  ["settled", "an archived thread", { ...quiet, archivedAt: at }, at],
  ["settled", "a reopened thread", { ...quiet, settledAt: at, settledOverride: "active" }, null],
  ["needs_input", "a finished thread", quiet, null],
  ["needs_input", "a thread that waits for an answer", asking, "request:1"],
] as const)("%s: %s", (event, _name, thread, occurrence) => {
  expect(threadEventOccurrence(thread, event)).toBe(
    occurrence === at ? DateTime.formatIso(at) : occurrence,
  );
});
