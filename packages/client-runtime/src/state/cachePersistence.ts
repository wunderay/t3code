import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

// Do not debounce upstream: its consumer can retain an older snapshot during a save.
export const runCachePersistence = Effect.fn("runCachePersistence")(function* <A, E, R>(
  queue: Queue.Queue<A>,
  persist: (value: A) => Effect.Effect<void, E, R>,
  schedule?: {
    readonly interval: Duration.Input;
    readonly flush: Effect.Effect<unknown>;
    readonly deferFirst: (value: A) => boolean;
  },
) {
  const wait = schedule
    ? schedule.flush.pipe(
        Effect.timeoutOrElse({ duration: schedule.interval, orElse: () => Effect.void }),
      )
    : Effect.sleep("10 seconds");
  let next = yield* Queue.take(queue);
  yield* schedule?.deferFirst(next) ? wait : Effect.sleep("500 millis");
  next = Option.getOrElse(yield* Queue.poll(queue), () => next);
  while (true) {
    yield* persist(next);
    yield* wait;
    next = yield* Queue.take(queue);
  }
});
