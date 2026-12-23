import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Duty from "./Duty.ts";

interface Event {
  readonly sequence: number;
}

/** An event log that generations share, and a `handler` of its events for each. */
const makeLog = Effect.gen(function* () {
  const recorded: Array<Event> = [];
  const live = yield* PubSub.unbounded<Event>();
  const read = (after: number, through?: number) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(live);
        const past = recorded.filter(
          ({ sequence }) => sequence > after && sequence <= (through ?? Infinity),
        );
        return through === undefined
          ? Stream.concat(
              Stream.fromIterable(past),
              Stream.fromSubscription(subscription).pipe(
                Stream.filter(({ sequence }) => sequence > (past.at(-1)?.sequence ?? after)),
              ),
            )
          : Stream.fromIterable(past);
      }),
    );
  const handled: Array<string> = [];
  return {
    handled,
    record: Effect.suspend(() => {
      const event = { sequence: recorded.length + 1 };
      recorded.push(event);
      return PubSub.publish(live, event);
    }),
    /** Subscribes from the log's end, as a layer does when it is built. */
    handler: (name: string, duty: Duty.DutyRecord) =>
      Duty.eventsOfShift(recorded.length, read).pipe(
        Stream.runForEach(({ sequence }) =>
          Effect.andThen(
            Effect.yieldNow,
            Effect.sync(() => handled.push(`${name} ${sequence}`)),
          ),
        ),
        Duty.onDuty,
        Effect.provideService(Duty.Duty, duty),
        Effect.forkChild,
      ),
    swap: (from: Duty.DutyRecord, to: Duty.DutyRecord) => {
      Duty.endShift(from, recorded.length);
      Duty.startShift(to, recorded.length);
    },
  };
});

it.effect("each recorded event reaches one generation, across shifts in both directions", () =>
  Effect.gen(function* () {
    const { handled, record, handler, swap } = yield* makeLog;
    const [first, second] = [Duty.make(true), Duty.make(false)];
    Duty.startShift(first, undefined);
    yield* handler("first", first);
    yield* Effect.yieldNow;
    yield* record;
    yield* handler("second", second);
    yield* TestClock.adjust(1);
    // Recorded but not delivered when the shift changes: the log still has it.
    yield* record;
    swap(first, second);
    yield* record;
    yield* TestClock.adjust("11 seconds");
    assert.isTrue(first.activity.isIdle());
    yield* record;
    swap(second, first);
    yield* record;
    yield* TestClock.adjust("11 seconds");
    assert.isTrue(second.activity.isIdle());
    assert.deepStrictEqual(
      handled.toSorted((a, b) => Number(a.at(-1)) - Number(b.at(-1))),
      ["first 1", "first 2", "second 3", "second 4", "first 5"],
    );
  }),
);

it.effect("leaves an event to the next shift when it arrives as this one ends", () =>
  Effect.gen(function* () {
    const duty = Duty.make(true);
    Duty.startShift(duty, undefined);
    const handled: Array<number> = [];
    const read = (_after: number, through?: number) =>
      through === undefined
        ? Stream.sync(() => {
            Duty.endShift(duty, 1);
            return { sequence: 2 };
          })
        : Stream.empty;
    yield* Duty.eventsOfShift(0, read).pipe(
      Stream.runForEach(({ sequence }) => Effect.sync(() => handled.push(sequence))),
      Duty.onDuty,
      Effect.provideService(Duty.Duty, duty),
      Effect.forkChild,
    );
    yield* TestClock.adjust("11 seconds");
    assert.isTrue(duty.activity.isIdle());
    assert.deepStrictEqual(handled, []);
  }),
);

it.effect("stops other work at the end of the shift, and starts it again with the next", () =>
  Effect.gen(function* () {
    const duty = Duty.make(false);
    const log: Array<string> = [];
    const run = (name: string, effect: Effect.Effect<void>) =>
      Effect.sync(() => log.push(`start ${name}`)).pipe(
        Effect.andThen(effect),
        Effect.onInterrupt(() => Effect.sync(() => log.push(`stop ${name}`))),
        Duty.onDuty,
        Effect.provideService(Duty.Duty, duty),
        Effect.forkChild,
      );
    yield* run("loop", Effect.never);
    yield* run("once", Effect.void);
    yield* TestClock.adjust("1 minute");
    assert.deepStrictEqual(log, []);
    assert.isTrue(duty.activity.isIdle());
    assert.isFalse(Duty.isOn(duty));

    Duty.startShift(duty, 0);
    yield* TestClock.adjust(1);
    assert.isFalse(duty.activity.isIdle());
    Duty.endShift(duty, 0);
    Duty.endShift(duty, 0);
    yield* TestClock.adjust(1);
    assert.isTrue(duty.activity.isIdle());
    Duty.startShift(duty, 0);
    yield* TestClock.adjust(1);
    assert.deepStrictEqual(log, ["start loop", "start once", "stop loop", "start loop"]);
  }),
);

it.effect("reports work that dies as this generation's failure, in words for a person", () =>
  Effect.gen(function* () {
    const duty = Duty.make(false);
    Duty.startShift(duty, 0);
    const exit = yield* Effect.die(new Error("broken loop")).pipe(
      Duty.onDuty,
      Effect.provideService(Duty.Duty, duty),
      Effect.exit,
    );
    assert.strictEqual(exit._tag, "Failure");
    const { failed } = duty;
    assert.strictEqual(yield* Deferred.await(failed), "broken loop");
  }),
);

it.effect("work for the next shift to take up ends with the shift, but not work begun later", () =>
  Effect.gen(function* () {
    const duty = Duty.make(false);
    Duty.startShift(duty, 0);
    const follow = Effect.never.pipe(
      Duty.duringShift,
      Effect.provideService(Duty.Duty, duty),
      Effect.forkChild({ startImmediately: true }),
    );
    const inShift = yield* follow;
    Duty.endShift(duty, 0);
    yield* Fiber.join(inShift);
    const later = yield* follow;
    assert.isFalse(duty.activity.isIdle());
    yield* Fiber.interrupt(later);
    assert.isTrue(duty.activity.isIdle());
  }),
);

it.effect("without generations everything runs at once", () =>
  Effect.gen(function* () {
    yield* Duty.standBy;
    assert.isFalse(yield* Duty.isSuccessor);
    assert.isTrue(Duty.isOn(undefined));
    assert.strictEqual(yield* Duty.onDuty(Effect.succeed("ran")), "ran");
    assert.strictEqual(yield* Duty.busy(Effect.succeed("ran")), "ran");
    yield* Duty.duringShift(Effect.void);
    yield* Effect.scoped(Duty.sessionScope);
  }),
);

it.effect("a session that ends is reported once its generation was replaced", () =>
  Effect.gen(function* () {
    let gone = 0;
    const duty = Duty.make(true, () => void gone++);
    const session = Effect.scoped(Duty.sessionScope).pipe(Effect.provideService(Duty.Duty, duty));
    Duty.startShift(duty, undefined);
    yield* session;
    assert.strictEqual(gone, 0);
    Duty.endShift(duty, 0);
    yield* session;
    assert.strictEqual(gone, 1);
  }),
);
