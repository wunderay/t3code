import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { liveBuildView } from "./liveBuilds.ts";

const idle: LiveBuildStatus = { running: null, change: null, problem: null, finishing: 0 };
const running = { hash: "0123456789abcdef", folder: "/checkout/dist" };
const view = (status: Partial<LiveBuildStatus>) => liveBuildView({ ...idle, ...status }, mSource);

it("has nothing to say while the installed version runs alone", () => {
  expect(view({})).toBeNull();
});

it("offers to go back, but not while another change is under way", () => {
  expect(view({ problem: "It failed." })).toMatchObject({ progress: "It failed.", rollback: null });
  expect(view({ running })?.rollback?.disabled).toBe(false);
  expect(view({ running, change: { build: running, step: "approval" } })?.rollback?.disabled).toBe(
    false,
  );
  expect(view({ running, change: { build: null, step: "handover" } })?.rollback?.disabled).toBe(
    true,
  );
});

it("names the threads on old code, or else says that old work goes on", () => {
  const oldThreads = [ThreadId.make("thread")];
  expect(view({ running, finishing: 1 })?.finishing).toMatch(/still finishing/);
  expect(view({ running, finishing: 1, oldThreads })).toMatchObject({
    finishing: null,
    oldThreads: { ids: oldThreads },
  });
});
