import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Schema from "effect/Schema";
import { makeRunUsage, usageSnapshot, UsageRequest } from "./RunUsage.ts";

const validRequest = Schema.is(UsageRequest);
const instanceId = ProviderInstanceId.make("account");
const owner = {
  id: ThreadId.make("thread"),
  activeRunId: RunId.make("run"),
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "opus" },
};
const checkedAt = "1970-01-01T00:00:00.000Z";
const provider = (usedPercent: number): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt,
    credentialFingerprint: "private",
    windows: [
      { id: "weekly", kind: "weekly", usedPercent, label: "private" },
      { id: "session", kind: "session", usedPercent: 99, label: "session" },
      { id: "seven_day_sonnet", kind: "weekly", usedPercent: 100, label: "other" },
      { id: "expired", kind: "weekly", usedPercent: 100, label: "expired", resetsAt: checkedAt },
      { id: "other", kind: "weekly", usedPercent: 100, label: "other", modelIds: ["other"] },
    ],
  },
});

it("excludes other models, expired windows and account details", () => {
  const result = usageSnapshot(provider(70), "opus", 1);
  assert.deepEqual(
    result.windows.map((w) => w.remainingPercent),
    [30, 1],
  );
  assert.notInclude(JSON.stringify(result), "private");
  assert.equal(usageSnapshot(provider(70), "opus", 700000).status, "stale");
  assert.isFalse(validRequest({ stopAtRemainingPercent: 101 }));
  assert.isFalse(validRequest({ stopAtRemainingPercent: -1 }));
});
const setup = Effect.gen(function* () {
  const state = { used: 70 as number | null, run: owner.activeRunId, stopped: [] as RunId[] };
  const read = makeRunUsage(yield* Effect.scope, {
    getThreadShell: () => Effect.succeed({ ...owner, activeRunId: state.run }),
    dispatch: (cmd) =>
      Effect.sync(() => {
        assert.equal(cmd.threadId, owner.id);
        assert.isTrue(cmd.holdQueue);
        state.stopped.push(cmd.runId);
      }),
  });
  const registry = {
    getProviders: Effect.sync(() => (state.used === null ? [] : [provider(state.used)])),
    refreshUsageLimits: () => Effect.void,
  };
  return { state, call: (input: typeof UsageRequest.Type) => read(owner, registry, input) };
});
it.effect("interrupts once when 29% remains, ignoring a smaller session quota", () =>
  Effect.gen(function* () {
    const { state, call } = yield* setup;
    const armed = yield* call({ stopAtRemainingPercent: 29 });
    assert.equal(armed.window, "weekly");
    assert.equal((yield* call({})).stopAtRemainingPercent, 29);
    yield* TestClock.adjust("4 seconds");
    assert.isEmpty(state.stopped);
    state.used = 71;
    yield* TestClock.adjust("6 seconds");
    assert.deepEqual(state.stopped, [owner.activeRunId]);
  }),
);
it.effect("does not stop a later run or a cancelled guard", () =>
  Effect.gen(function* () {
    const { state, call } = yield* setup;
    yield* call({ stopAtRemainingPercent: 29 });
    yield* call({ cancelStop: true });
    state.used = 95;
    yield* TestClock.adjust("3 seconds");
    assert.isEmpty(state.stopped);
    state.used = 70;
    yield* call({ stopAtRemainingPercent: 29 });
    state.run = RunId.make("next");
    state.used = 89;
    yield* TestClock.adjust("3 seconds");
    assert.isEmpty(state.stopped);
  }),
);
it.effect("will not claim an unavailable stop, and pauses if readings disappear after arming", () =>
  Effect.gen(function* () {
    const { state, call } = yield* setup;
    assert.isUndefined(
      (yield* call({ window: "monthly", stopAtRemainingPercent: 29 })).stopAtRemainingPercent,
    );
    yield* call({ stopAtRemainingPercent: 29 });
    state.used = null;
    yield* TestClock.adjust("3 seconds");
    assert.deepEqual(state.stopped, [owner.activeRunId]);
  }),
);
