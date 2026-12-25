/**
 * Replaces the running server by a new build without stopping an agent. The new generation starts
 * beside the old one, takes over between two recorded events, and gives the work back when it fails
 * within a minute. The old one finishes what it began, on its own code, and then closes.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import packageJson from "../../package.json" with { type: "json" };
import * as Duty from "./Duty.ts";
import type { Door } from "./FrontDoor.ts";
import * as Generation from "./Generation.ts";
import { installedUrl } from "./installedApp.ts";

export class HandoverError extends Schema.TaggedError<HandoverError>()("HandoverError", {
  /** `start`: the running server was never touched. `run`: the new one had taken over. */
  stage: Schema.Literals(["start", "run"]),
  reason: Schema.String,
}) {
  override get message(): string {
    return this.stage === "start"
      ? `The new server build did not start, so nothing changed: ${this.reason}`
      : `The new server build failed, so the one before runs again: ${this.reason}`;
  }
}

/** A build of the server. Plain functions: it brings its own copy of Effect. */
export interface Build {
  /** Its `Duty.VERSION`. */
  readonly version: number;
  /** Starts a generation. `built` rejects with a `Cause`; `close` also stops one still starting. */
  readonly start: (
    host: ReturnType<typeof Generation.makeHost>,
    duty: Duty.DutyRecord,
  ) => { readonly built: Promise<void>; readonly close: () => Promise<void> };
}

interface Running {
  readonly duty: Duty.DutyRecord;
  /** Done once every layer is built, some of which wait for its shift. */
  readonly built: Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

const START_TIMEOUT = "2 minutes";
const CHECK_TIMEOUT = "30 seconds";
/** How long a new generation can still give the work back. */
const PROBATION = "1 minute";
/** Idle this long, a generation has nothing left that could begin more. */
const IDLE_BEFORE_CLOSING = "5 seconds";
/** How long an app may wait for its last answers, such as a push, from a replaced generation. */
const LAST_ANSWERS = "10 minutes";
/** The same from one that failed, whose answers may never come. */
const LAST_ANSWERS_OF_FAILED = "10 seconds";

/** What the process started with, for the generations that come after. */
export interface Installed {
  readonly build: Build;
  readonly version: string;
  readonly url: string;
  /** The services the server started with. */
  readonly context: Context.Context<never>;
  /** Runs `build` in place of the running one. Rejects, saying why, when that did not hold. */
  readonly next: (build: Build) => Promise<void>;
  /** How many replaced generations still finish what they began. */
  readonly finishing: () => number;
  /** The threads whose agents those still run. */
  readonly oldThreads: () => ReadonlyArray<ThreadId>;
  /** Called whenever one of those let a thread go or closed. */
  readonly onProgress: Set<() => void>;
}

/** `layer` as a build, with the services it runs in. */
export const buildOf = <A, E, R>(layer: Layer.Layer<A, E, R>): Effect.Effect<Build, never, R> =>
  Effect.contextWith((context: Context.Context<R>) =>
    Effect.succeed({
      version: Duty.VERSION,
      start: (host, duty) => {
        const scope = Scope.makeUnsafe();
        // Its own memo map: layers are shared through the host, by name.
        const memoMap = duty.first ? host.memoMap : Layer.makeMemoMapUnsafe();
        const building = Effect.runForkWith(context)(
          Layer.buildWithMemoMap(layer, memoMap, scope).pipe(
            Effect.provideService(Generation.Host, host),
            Effect.provideService(Duty.Duty, duty),
          ),
        );
        const run = Effect.runPromiseWith(context);
        return {
          built: run(Fiber.await(building)).then((exit) => {
            if (Exit.isFailure(exit)) throw exit.cause;
          }),
          close: () =>
            run(Effect.andThen(Fiber.interrupt(building), Scope.close(scope, Exit.void))),
        };
      },
    }),
  );

/** Its code is loaded only now: most servers never need it. */
const answersApps = (duty: Duty.DutyRecord) =>
  Effect.promise(() => import("./check.ts")).pipe(
    Effect.flatMap((check) => check.answersApps(duty)),
  );

/** Sends the apps of a generation that is off duty to the one that is on. */
const dismissClients = ({ clients }: Duty.DutyRecord, patience: Duration.Input) =>
  Effect.sync(() => {
    for (const dismiss of clients) dismiss(patience);
  });

/** Runs `first`, and replaces it by the builds given to `next`, until the scope closes. */
export const make = Effect.fn("Handover.make")(function* (
  first: Build,
  memoMap: Layer.MemoMap,
  {
    check = answersApps,
    probation = PROBATION,
  }: {
    readonly check?: typeof answersApps;
    readonly probation?: Duration.Input;
  } = {},
) {
  const context = yield* Effect.context();
  const installed: Installed = {
    build: first,
    version: packageJson.version,
    url: installedUrl(),
    context,
    next: (build) =>
      Effect.runPromiseWith(context)(
        next(build).pipe(
          // The process is stopping, and whoever waits with it.
          Effect.catchCauseIf(Cause.hasInterruptsOnly, () => Effect.never),
        ),
      ),
    finishing: () => generations.size - 1,
    oldThreads: () =>
      [...generations].flatMap(({ duty }) => (Duty.isOn(duty) ? [] : duty.threads())),
    onProgress: new Set(),
  };
  const host = Generation.makeHost(memoMap, installed);
  const scope = yield* Effect.scope;
  const oneAtATime = yield* Semaphore.make(1);
  const generations = new Set<Running>();

  const tellProgress = () => {
    for (const listener of installed.onProgress) listener();
  };

  const start = (build: Build, duty: Duty.DutyRecord): Running => {
    const { built, close } = build.start(host, duty);
    const outcome = built.then(
      () => Exit.void,
      (cause: unknown) =>
        Cause.isCause(cause) ? Exit.failCause(cause as Cause.Cause<never>) : Exit.die(cause),
    );
    let closing: Promise<void> | undefined;
    const running: Running = {
      duty,
      built: Effect.flatten(Effect.promise(() => outcome)),
      close: Effect.promise(
        () =>
          (closing ??= close().finally(() => {
            generations.delete(running);
            tellProgress();
          })),
      ),
    };
    generations.add(running);
    return running;
  };

  /** Closes a generation that is off duty once all it began has ended. */
  const closeWhenIdle = Effect.fnUntraced(function* (
    { duty, close }: Running,
    door: Door | undefined,
  ) {
    const isIdle = () => duty.activity.isIdle() && door?.isAnswered() !== false;
    while (true) {
      yield* duty.activity.awaitIdle;
      const wasIdle = isIdle();
      yield* Effect.sleep(IDLE_BEFORE_CLOSING);
      if (wasIdle && isIdle()) break;
    }
    yield* close;
  });

  const failure = ({ failed }: Duty.DutyRecord) =>
    Effect.flatMap(Deferred.await(failed), (reason) => Effect.die(new Error(reason)));

  const replaceBy = Effect.fnUntraced(function* (build: Build) {
    const old = current;
    const duty = Duty.make(false, tellProgress);
    const fresh = start(build, duty);
    yield* Deferred.await(duty.standingBy).pipe(
      Effect.raceFirst(Effect.andThen(fresh.built, Effect.never)),
      Effect.raceFirst(failure(duty)),
      Effect.timeout(START_TIMEOUT),
      Effect.catchCause((cause) =>
        Effect.andThen(
          fresh.close,
          Effect.fail(new HandoverError({ stage: "start", reason: Duty.reasonOf(cause) })),
        ),
      ),
    );
    const oldDoor = old.duty.frontDoor?.current();

    // One step: every event, request and piece of work is one generation's or the other's.
    yield* old.duty.atLastEvent((sequence) => {
      Duty.endShift(old.duty, sequence);
      Duty.startShift(duty, sequence);
      duty.frontDoor?.useNewest();
      current = fresh;
    });
    const freshDoor = duty.frontDoor?.current();

    const works = yield* fresh.built.pipe(
      Effect.andThen(Deferred.await(duty.ready)),
      Effect.andThen(check(duty)),
      Effect.timeout(CHECK_TIMEOUT),
      Effect.tap(() => dismissClients(old.duty, LAST_ANSWERS)),
      Effect.andThen(Effect.sleep(probation)),
      Effect.andThen(check(duty).pipe(Effect.timeout(CHECK_TIMEOUT))),
      Effect.raceFirst(failure(duty)),
      Effect.exit,
    );
    if (Exit.isSuccess(works)) {
      yield* Effect.forkIn(closeWhenIdle(old, oldDoor), scope);
      return;
    }
    yield* old.duty.atLastEvent((sequence) => {
      Duty.endShift(duty, sequence);
      Duty.startShift(old.duty, sequence);
      oldDoor?.use();
      current = old;
    });
    yield* dismissClients(duty, LAST_ANSWERS_OF_FAILED);
    yield* Effect.forkIn(closeWhenIdle(fresh, freshDoor), scope);
    return yield* new HandoverError({ stage: "run", reason: Duty.reasonOf(works.cause) });
  });

  /** Succeeds once `build` has run the server for a minute. Waits for a handover in progress. */
  const next = Effect.fn("Handover.next")(function* (build: Build) {
    if (build.version !== Duty.VERSION) {
      return yield* new HandoverError({
        stage: "start",
        reason: "it takes over in a way this server does not know. Restart the server to use it.",
      });
    }
    // In the process's scope: whoever asked may be gone before it is done.
    const handover = yield* replaceBy(build).pipe(oneAtATime.withPermits(1), Effect.forkIn(scope));
    return yield* Fiber.join(handover);
  });

  // The one on duty first: it stops the agents of all, and records what a restart goes on with.
  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      [...generations].toSorted((a, b) => Number(Duty.isOn(b.duty)) - Number(Duty.isOn(a.duty))),
      ({ close }) => close,
      { discard: true },
    ),
  );

  const firstDuty = Duty.make(true, tellProgress);
  Duty.startShift(firstDuty, undefined);
  let current = start(first, firstDuty);
  yield* current.built;

  return { installed, next };
});

/** `Layer.launch` for the server. */
export const launch = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  Effect.contextWith((context: Context.Context<never>) =>
    buildOf(layer).pipe(
      Effect.flatMap((build) => make(build, Layer.CurrentMemoMap.forkOrCreate(context))),
      Effect.andThen(Effect.never),
      // `Build` rejects with the layer's own cause.
      Effect.mapError((error): E => error),
      Effect.scoped,
    ),
  );
