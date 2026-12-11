import { assert, it } from "@effect/vitest";

import { planRelaunch } from "./DesktopKeepAlivePolicy.ts";

it("relaunches after a stable run at once and resets the failed-start count", () => {
  assert.deepEqual(planRelaunch(4, 60_000), { delayMs: 3_000, nextAttempt: 0 });
});

it("backs off failed starts, capped at a minute", () => {
  assert.deepEqual(planRelaunch(0, 500), { delayMs: 3_000, nextAttempt: 1 });
  assert.deepEqual(planRelaunch(3, 500), { delayMs: 8_000, nextAttempt: 4 });
  assert.deepEqual(planRelaunch(4, 500), { delayMs: 16_000, nextAttempt: 5 });
});

it("gives up after five failed starts in a row", () => {
  assert.isNull(planRelaunch(5, 500));
});
