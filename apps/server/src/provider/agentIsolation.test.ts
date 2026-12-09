import { assert, it } from "@effect/vitest";
import { AgentIsolation } from "@t3tools/shared/AgentIsolation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layer } from "./agentIsolation.ts";
import { ThreadIsolation, type WrapInput } from "./threadIsolation.ts";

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
