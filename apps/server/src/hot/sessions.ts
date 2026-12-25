/**
 * The agents' sessions of every server generation. A generation goes on running a session it
 * opened, on its own code, until the thread's next turn finds it quiet: the generation that starts
 * that turn then takes the thread over and resumes it.
 */
import type { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  ProviderSessionManagerV2,
  type ProviderSessionManagerV2Shape,
} from "../orchestration-v2/ProviderSessionManager.ts";
import { kept } from "./Generation.ts";

export const make = Effect.fnUntraced(function* (own: ProviderSessionManagerV2Shape) {
  // Oldest first. Raise the version with any change to what a manager must offer.
  const managers = yield* kept(
    "session managers",
    1,
    Effect.sync(() => new Set<ProviderSessionManagerV2Shape>()),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => managers.add(own)),
    () => Effect.sync(() => managers.delete(own)),
  );

  /** The one the thread is in, or else one with the session, or else this generation's. */
  const holding = Effect.fnUntraced(function* (id: ProviderSessionId, threadId?: ThreadId) {
    if (managers.size === 1) return own;
    const ownFirst = [own, ...[...managers].filter((manager) => manager !== own)];
    if (threadId !== undefined)
      for (const manager of ownFirst) if (yield* manager.isLive(id, threadId)) return manager;
    for (const manager of ownFirst) if (yield* manager.isLive(id)) return manager;
    return own;
  });
  const inEach =
    <Input, E>(
      use: (manager: ProviderSessionManagerV2Shape, input: Input) => Effect.Effect<void, E>,
    ) =>
    (input: Input) =>
      Effect.suspend(() =>
        Effect.forEach([...managers], (manager) => use(manager, input), {
          concurrency: "unbounded",
          discard: true,
        }),
      );

  return ProviderSessionManagerV2.of({
    ...own,
    shutdown: inEach((manager) => manager.shutdown)(undefined),
    open: Effect.fn("GenerationSessions.open")(function* (input) {
      const holder = yield* holding(input.providerSessionId, input.threadId);
      if (holder === own) return yield* own.open(input);
      if (input.startedByProvider !== true)
        yield* (holder.giveUpThread?.(input) ?? Effect.void).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("The thread's session could not move to the newer server code", {
              threadId: input.threadId,
              cause,
            }),
          ),
        );
      // Work still running in it keeps the thread on the code that runs that work.
      const kept = yield* holder.isLive(input.providerSessionId, input.threadId);
      return yield* (kept ? holder : own).open(input);
    }),
    checkCompatible: Effect.fn("GenerationSessions.checkCompatible")(function* (input) {
      return yield* (yield* holding(input.providerSessionId)).checkCompatible(input);
    }),
    get: Effect.fn("GenerationSessions.get")(function* (id, threadId, options) {
      return yield* (yield* holding(id, threadId)).get(id, threadId, options);
    }),
    isLive: Effect.fn("GenerationSessions.isLive")(function* (id, threadId) {
      return yield* (yield* holding(id, threadId)).isLive(id, threadId);
    }),
    detach: Effect.fn("GenerationSessions.detach")(function* (input) {
      return yield* (yield* holding(input.providerSessionId, input.threadId)).detach(input);
    }),
    holdForTurnStart: Effect.fn("GenerationSessions.holdForTurnStart")(function* (input, effect) {
      const holder = yield* holding(input.providerSessionId, input.threadId);
      return yield* holder.holdForTurnStart(input, effect);
    }),
    releaseUnlessBusy: Effect.fn("GenerationSessions.releaseUnlessBusy")(function* (input) {
      const holder = yield* holding(input.providerSessionId, input.threadId);
      return yield* holder.releaseUnlessBusy(input);
    }),
    otherWorkingThreads: Effect.fn("GenerationSessions.otherWorkingThreads")(function* (input) {
      const holder = yield* holding(input.providerSessionId, input.threadId);
      return yield* holder.otherWorkingThreads(input);
    }),
    forgetLoadedProviderThread: Effect.fn("GenerationSessions.forgetLoadedProviderThread")(
      function* (input) {
        const holder = yield* holding(input.providerSessionId, input.threadId);
        yield* holder.forgetLoadedProviderThread(input);
      },
    ),
    close: inEach((manager, id) => manager.close(id)),
    closeInstance: inEach((manager, id) => manager.closeInstance(id)),
    release: inEach((manager, input) => manager.release(input)),
  });
});

/** `ProviderSessionManagerV2` for the server: this generation's own, and the others' through it. */
export const layer = Layer.effect(
  ProviderSessionManagerV2,
  Effect.flatMap(ProviderSessionManagerV2, make),
);
