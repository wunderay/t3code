import { assert, it } from "@effect/vitest";
import { AgentIsolation } from "@t3tools/shared/AgentIsolation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layer } from "./agentIsolation.ts";
import { ThreadIsolation, type WrapInput } from "./threadIsolation.ts";

it.effect("reports a thread on a server T3 Code did not start, as thread isolation decides", () =>
  Effect.gen(function* () {
    const checked: Array<unknown> = [];
    const released: Array<string> = [];
    yield* Effect.gen(function* () {
      const agentIsolation = yield* AgentIsolation;
      assert.isTrue(yield* agentIsolation.isolates!("opencode", "thread-1"));
      yield* agentIsolation.unsandboxed!({
        provider: "opencode",
        threadId: "thread-1",
        reason: "not started here",
      });
      assert.deepEqual(released, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.succeed(ThreadIsolation, {
              ...ThreadIsolation.defaultValue(),
              isolates: ({ driver, thread }) =>
                Effect.succeed(driver === "opencode" && thread === "thread-1"),
              check: (input) => Effect.sync(() => void checked.push(input)),
              release: (key) => Effect.sync(() => void released.push(key)),
            }),
          ),
        ),
      ),
    );
    // The mark lasts as long as the session's scope, and is this report's own.
    assert.deepEqual(checked, [
      {
        driver: "opencode",
        thread: "thread-1",
        key: released[0],
        session: released[0],
        reason: "not started here",
      },
    ]);
    assert.lengthOf(released, 1);
  }),
);

it.effect("hands a provider's thread folders to thread isolation, to read", () =>
  Effect.gen(function* () {
    const wrapped: Array<WrapInput> = [];
    const agentIsolation = yield* AgentIsolation.pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.succeed(ThreadIsolation, {
              ...ThreadIsolation.defaultValue(),
              wrap: (input) => Effect.sync(() => void wrapped.push(input)),
            }),
          ),
        ),
      ),
    );
    yield* agentIsolation.wrap({
      provider: "pi",
      threadId: "thread-1",
      command: "pi",
      args: [],
      cwd: "/worktrees/feature",
      env: {},
      folders: ["/projects/app"],
    });
    assert.deepEqual(wrapped[0]?.folders, ["/projects/app"]);
  }).pipe(Effect.scoped),
);

const target = { provider: "antigravity", threadId: "thread-1" };

it.effect("shares a file with the sandbox a thread's agent runs in, while it runs", () =>
  Effect.gen(function* () {
    const defaults = yield* ThreadIsolation;
    const isolation = yield* AgentIsolation.pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.succeed(ThreadIsolation, {
              ...defaults,
              wrap: (input) =>
                Effect.succeed({ command: "sandbox", args: [input.command], env: {} } as never),
              share: (key, file) => Effect.succeed(`${key}/${file}`),
            }),
          ),
        ),
      ),
    );

    assert.strictEqual(yield* isolation.share(target, "a.pdf"), "a.pdf");
    const inside = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* isolation.wrap({ ...target, command: "agy", args: [], cwd: ".", env: {} });
        return yield* isolation.share(target, "a.pdf");
      }),
    );
    assert.strictEqual(inside, "agent:antigravity:thread-1:1/a.pdf");
    assert.strictEqual(yield* isolation.share(target, "a.pdf"), "a.pdf");
  }),
);
