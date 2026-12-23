import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as Duty from "./Duty.ts";
import type { Door, FrontDoor } from "./FrontDoor.ts";
import * as Generation from "./Generation.ts";
import * as Handover from "./Handover.ts";

/** Builds that log what they do, and a front door that logs whose it is. */
const setup = () => {
  const lines: Array<string> = [];
  const waiting = new Map<string, Deferred.Deferred<void>>();
  const log = {
    push: (line: string) => {
      lines.push(line);
      const waiter = waiting.get(line);
      if (waiter !== undefined) Deferred.doneUnsafe(waiter, Exit.void);
    },
    /** What was logged since the last call, once `last` was. */
    until: (last: string) =>
      Effect.gen(function* () {
        if (!lines.includes(last)) {
          const waiter = Deferred.makeUnsafe<void>();
          waiting.set(last, waiter);
          yield* Deferred.await(waiter);
          waiting.delete(last);
        }
        return lines.splice(0);
      }),
    lines,
  };
  const duties = new Map<string, Duty.DutyRecord>();
  const unanswered = new Set<string>();
  const doors: Array<Door> = [];
  let door: Door | undefined;
  const frontDoor = {
    current: () => door,
    useNewest: () => doors.at(-1)?.use(),
  } as FrontDoor["Service"];
  const openDoor = (name: string) => {
    const opened: Door = {
      listeners: [],
      use: () => {
        door = opened;
        log.push(`door ${name}`);
      },
      isAnswered: () => !unanswered.has(name),
    };
    doors.push(opened);
    if (doors.length === 1) opened.use();
  };

  const build = (
    name: string,
    start: (duty: Duty.DutyRecord) => Effect.Effect<void, string> = () => Effect.void,
    takeOver: Effect.Effect<void> = Effect.void,
  ) =>
    Handover.buildOf(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const duty = (yield* Duty.Duty)!;
          duties.set(name, duty);
          yield* Effect.addFinalizer(() => Effect.sync(() => log.push(`close ${name}`)));
          duty.frontDoor = frontDoor;
          duty.clients.add((patience) => log.push(`dismiss clients of ${name} in ${patience}`));
          duty.atLastEvent = (use) =>
            Effect.sync(() => {
              log.push(`handover by ${name}`);
              use(7);
            });
          if (name === "failing" || name === "third") log.push(`started ${name}`);
          else openDoor(name);
          yield* start(duty);
          yield* Duty.standBy.pipe(
            Effect.andThen(Effect.sync(() => log.push(`on duty ${name}`))),
            Effect.andThen(takeOver),
            Effect.andThen(Deferred.succeed(duty.ready, undefined)),
            Effect.forkScoped,
          );
        }),
      ),
    );
  const isOnDuty = (name: string) => Duty.isOn(duties.get(name));
  return { log, duties, unanswered, build, isOnDuty };
};

const answers = () => Effect.void;
const makeServer = (first: Handover.Build, check = answers) =>
  Handover.make(first, Layer.makeMemoMapUnsafe(), { check });

it.effect("hands over at one event, and closes the old generation once it is idle", () =>
  Effect.gen(function* () {
    const { log, duties, unanswered, build, isOnDuty } = setup();
    const scope = yield* Scope.make();
    const server = yield* makeServer(yield* build("first")).pipe(Scope.provide(scope));
    assert.deepStrictEqual(yield* log.until("on duty first"), ["door first", "on duty first"]);

    const endTurn = duties.get("first")!.activity.tracker.enqueue();
    const next = yield* Effect.forkChild(server.next(yield* build("second")));
    assert.deepStrictEqual(yield* log.until("dismiss clients of first in 10 minutes"), [
      "handover by first",
      "door second",
      "on duty second",
      "dismiss clients of first in 10 minutes",
    ]);
    assert.deepStrictEqual([isOnDuty("first"), isOnDuty("second")], [false, true]);
    assert.strictEqual(duties.get("second")!.shift!.after, 7);
    yield* TestClock.adjust("1 minute");
    yield* Fiber.join(next);

    // A running turn, then a request, keep it open.
    yield* TestClock.adjust("1 hour");
    unanswered.add("first");
    endTurn();
    yield* TestClock.adjust("1 minute");
    assert.deepStrictEqual(log.lines, []);
    unanswered.delete("first");
    yield* TestClock.adjust("10 seconds");
    assert.deepStrictEqual(yield* log.until("close first"), ["close first"]);
    yield* Scope.close(scope, Exit.void);
    assert.deepStrictEqual(log.lines, ["close second"]);
  }),
);

it.effect("changes nothing when the new build does not start", () =>
  Effect.gen(function* () {
    const { log, build, isOnDuty } = setup();
    const server = yield* makeServer(yield* build("first"));
    yield* log.until("on duty first");

    const failing = [
      yield* build("failing", () => Effect.fail("no database")),
      yield* build("failing", ({ failed }) =>
        Effect.asVoid(Deferred.succeed(failed, "startup broke")),
      ),
      yield* build("failing", () => Effect.never),
    ];
    const reasons: Array<string> = [];
    for (const broken of failing) {
      const next = yield* Effect.forkChild(Effect.flip(server.next(broken)));
      yield* log.until("started failing");
      yield* TestClock.adjust("2 minutes");
      const { stage, message } = yield* Fiber.join(next);
      assert.strictEqual(stage, "start");
      reasons.push(message);
      assert.deepStrictEqual(log.lines.splice(0), ["close failing"]);
    }
    assert.include(reasons[0], "no database");
    assert.include(reasons[1], "startup broke");
    assert.include(reasons[2], "timed out");
    const unknown = { ...(yield* build("second")), version: Duty.VERSION + 1 };
    assert.include((yield* Effect.flip(server.next(unknown))).message, "Restart the server");
    assert.deepStrictEqual(log.lines, []);
    assert.isTrue(isOnDuty("first"));
  }).pipe(Effect.scoped),
);

it.effect("gives the work back when the new build fails within a minute", () =>
  Effect.gen(function* () {
    const { log, duties, build, isOnDuty } = setup();
    let failingCheck = 0;
    let checks = 0;
    const server = yield* makeServer(yield* build("first"), () =>
      Effect.suspend(() => (++checks === failingCheck ? Effect.die("no answer") : Effect.void)),
    );
    yield* log.until("on duty first");

    const fail = Effect.fnUntraced(function* (
      second: Handover.Build,
      cause: Effect.Effect<unknown>,
    ) {
      const next = yield* Effect.forkChild(Effect.flip(server.next(second)));
      yield* log.until("door second");
      yield* cause;
      const logged = yield* log.until("dismiss clients of second in 10 seconds");
      assert.isTrue(logged.includes("door first"));
      assert.deepStrictEqual([isOnDuty("first"), isOnDuty("second")], [true, false]);
      const { stage, message } = yield* Fiber.join(next);
      assert.strictEqual(stage, "run");
      yield* TestClock.adjust("5 seconds");
      yield* log.until("close second");
      checks = 0;
      return message;
    });
    const second = yield* build("second");

    failingCheck = 1;
    assert.include(yield* fail(second, Effect.void), "no answer");
    failingCheck = 2;
    assert.include(
      yield* fail(
        second,
        Effect.andThen(
          log.until("dismiss clients of first in 10 minutes"),
          TestClock.adjust("1 minute"),
        ),
      ),
      "no answer",
    );
    failingCheck = 0;
    assert.include(
      yield* fail(
        second,
        Effect.suspend(() => Deferred.succeed(duties.get("second")!.failed, "a loop died")),
      ),
      "a loop died",
    );
    assert.include(
      yield* fail(yield* build("second", undefined, Effect.never), TestClock.adjust("30 seconds")),
      "timed out",
    );
  }).pipe(Effect.scoped),
);

it.effect("stops the generation on duty before the ones that finish their work", () =>
  Effect.gen(function* () {
    const { log, duties, build } = setup();
    const scope = yield* Scope.make();
    const server = yield* makeServer(yield* build("first")).pipe(Scope.provide(scope));
    yield* log.until("on duty first");
    duties.get("first")!.activity.tracker.enqueue();
    const second = yield* Effect.forkChild(server.next(yield* build("second")));
    yield* log.until("dismiss clients of first in 10 minutes");
    yield* TestClock.adjust("1 minute");
    yield* Fiber.join(second);
    yield* Effect.forkChild(server.next(yield* build("third", () => Effect.never)));
    yield* log.until("started third");
    yield* Scope.close(scope, Exit.void);
    assert.deepStrictEqual(log.lines.toSorted(), ["close first", "close second", "close third"]);
    assert.isBelow(log.lines.indexOf("close second"), log.lines.indexOf("close first"));
  }),
);

it.effect("launch runs one generation, and fails as its layer does", () =>
  Effect.gen(function* () {
    const { log } = setup();
    const fiber = yield* Effect.forkChild(
      Handover.launch(
        Layer.effectDiscard(
          Effect.acquireRelease(
            Effect.map(Generation.Host, (host) => log.push(`open ${host !== undefined}`)),
            () => Effect.sync(() => log.push("close")),
          ),
        ),
      ),
    );
    yield* log.until("open true");
    yield* Fiber.interrupt(fiber);
    assert.deepStrictEqual(log.lines, ["close"]);
    const failed = Handover.launch(Layer.effectDiscard(Effect.fail("taken" as const)));
    assert.strictEqual(yield* Effect.flip(failed), "taken");
  }),
);
