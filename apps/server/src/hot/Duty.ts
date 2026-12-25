/**
 * While several generations of the server share a process, one is on duty: it reacts to recorded
 * events, claims queued work and starts what is due. The others only finish what they began.
 * Without a `Duty` (tests, CLI commands) everything here behaves as if always on duty.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { FrontDoor } from "./FrontDoor.ts";

/** Raise it when a generation could not work with an older or newer build's `Duty`. */
export const VERSION = 1;

interface Shift {
  /** The last recorded event the generation before handles; undefined when the process starts. */
  readonly after: number | undefined;
  /** The last recorded event this generation handles, once the shift is over. */
  through: number | undefined;
  readonly over: Deferred.Deferred<void>;
}

/** Work of one shift, and the event streams it follows. */
interface Task {
  readonly shift: Shift;
  openStreams: number;
  /** One that opens after another closed was opened again, so it goes on from where it asks. */
  closedStreams: number;
  readonly streamsClosed: Deferred.Deferred<void>;
}

export interface DutyRecord {
  /** Also starts the process: recovers what the last one left, opens the browser. */
  readonly first: boolean;
  shift: Shift | undefined;
  shiftStarted: Deferred.Deferred<void>;
  readonly standingBy: Deferred.Deferred<void>;
  /** Accepts commands. */
  readonly ready: Deferred.Deferred<void>;
  /** Why this generation cannot stay on duty. */
  readonly failed: Deferred.Deferred<string>;
  /** What sends clients to this generation or another. Set by this generation's HTTP server. */
  frontDoor: FrontDoor["Service"] | undefined;
  /** A sign-in for as long as the scope is open, to check this generation with. Set by ws.ts. */
  signIn: Effect.Effect<string, never, Scope.Scope>;
  /** Asks each app connected to this generation to connect again, within that time. */
  readonly clients: Set<(patience: Duration.Input) => void>;
  /** Passes on the last event recorded, before another can be. Set by this generation's EventSink. */
  atLastEvent: (use: (sequence: number) => void) => Effect.Effect<void>;
  /** The threads in this generation's sessions. Set by its ProviderSessionManager. */
  threads: () => ReadonlyArray<ThreadId>;
  /** Called when one of them leaves, or its session ends, while this generation is off duty. */
  readonly onThreadGone: () => void;
  /** What must end before this generation closes. */
  readonly activity: Quiescence.QuiescenceController;
}

export class Duty extends Context.Reference<DutyRecord | undefined>("t3/hot/Duty", {
  defaultValue: () => undefined,
}) {}

class CurrentTask extends Context.Reference<Task | undefined>("t3/hot/Duty/CurrentTask", {
  defaultValue: () => undefined,
}) {}

const AFTER_STREAMS_GRACE = "10 seconds";

export const make = (first: boolean, onThreadGone = () => {}): DutyRecord => ({
  first,
  onThreadGone,
  shift: undefined,
  shiftStarted: Deferred.makeUnsafe(),
  standingBy: Deferred.makeUnsafe(),
  ready: Deferred.makeUnsafe(),
  failed: Deferred.makeUnsafe(),
  frontDoor: undefined,
  signIn: Effect.die("This generation has no WebSocket yet."),
  clients: new Set(),
  atLastEvent: () => Effect.die("This generation has no event log yet."),
  threads: () => [],
  activity: Quiescence.makeController(),
});

/** For the person, who is shown it: without the stack. */
export const reasonOf = <E>(cause: Cause.Cause<E>) =>
  Cause.prettyErrors(cause)
    .map(({ message }) => message)
    .join("; ");

export const isOn = (duty: DutyRecord | undefined): boolean =>
  duty === undefined || duty.shift !== undefined;

export const startShift = (duty: DutyRecord, after: number | undefined) => {
  duty.shift = { after, through: undefined, over: Deferred.makeUnsafe() };
  Deferred.doneUnsafe(duty.shiftStarted, Exit.void);
};

/** Its tasks still handle the events up to `through`; `duty.activity` counts them until then. */
export const endShift = (duty: DutyRecord, through: number) => {
  const { shift } = duty;
  if (shift === undefined) return;
  shift.through = through;
  duty.shift = undefined;
  duty.shiftStarted = Deferred.makeUnsafe();
  Deferred.doneUnsafe(shift.over, Exit.void);
};

const awaitShift = (duty: DutyRecord): Effect.Effect<Shift> =>
  Effect.suspend(() =>
    duty.shift === undefined
      ? Effect.andThen(Deferred.await(duty.shiftStarted), awaitShift(duty))
      : Effect.succeed(duty.shift),
  );

/** Keeps this generation from closing until `effect` ends, however many shifts that takes. */
export const busy = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(Duty, (duty) =>
    duty === undefined
      ? effect
      : Effect.acquireUseRelease(
          Effect.sync(duty.activity.tracker.enqueue),
          () => Effect.provideService(effect, CurrentTask, undefined),
          (release) => Effect.sync(release),
        ),
  );

/** Keeps this generation from closing until the scope of an agent's session closes. */
export const sessionScope: Effect.Effect<void, never, Scope.Scope> = Effect.flatMap(Duty, (duty) =>
  duty === undefined
    ? Effect.void
    : Effect.acquireRelease(Effect.sync(duty.activity.tracker.enqueue), (release) =>
        Effect.sync(() => {
          release();
          if (!isOn(duty)) duty.onThreadGone();
        }),
      ).pipe(Effect.asVoid),
);

/** When the shift is over: once its streams ended, with a little time for what they set off. */
const taskOver = (task: Task) =>
  Deferred.await(task.shift.over).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        task.openStreams === 0
          ? Effect.void
          : Effect.andThen(Deferred.await(task.streamsClosed), Effect.sleep(AFTER_STREAMS_GRACE)),
      ),
    ),
  );

/**
 * Runs `effect` while this generation is on duty: from the start of each shift to its end, and not
 * again once it has completed. Event streams it opens end by themselves after the shift's last
 * event, so it then ends by itself; anything else is interrupted.
 */
export const onDuty = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.flatMap(Duty, (duty) =>
    duty === undefined
      ? effect
      : Effect.gen(function* () {
          while (true) {
            const shift = yield* awaitShift(duty);
            const task: Task = {
              shift,
              openStreams: 0,
              closedStreams: 0,
              streamsClosed: Deferred.makeUnsafe(),
            };
            const outcome = yield* effect.pipe(
              Effect.provideService(CurrentTask, task),
              Effect.exit,
              Effect.raceFirst(Effect.as(taskOver(task), undefined)),
              busy,
            );
            if (outcome === undefined || (Exit.isSuccess(outcome) && shift.through !== undefined))
              continue;
            if (Exit.isFailure(outcome) && !Cause.hasInterruptsOnly(outcome.cause)) {
              yield* Effect.logError("Background work of the server stopped.", outcome.cause);
              yield* Deferred.succeed(duty.failed, reasonOf(outcome.cause));
            }
            return yield* outcome;
          }
        }),
  );

/**
 * The events recorded after `after`, live, for whoever reacts to them. In `onDuty` they are this
 * shift's: the ones after the last shift's, ending with the last before the next one's, so each
 * event reaches one generation. `read` ends at `through`, or follows live events without it.
 */
export const eventsOfShift = <A extends { readonly sequence: number }, E, R>(
  after: number,
  read: (after: number, through?: number) => Stream.Stream<A, E, R>,
): Stream.Stream<A, E, R> =>
  Stream.unwrap(
    Effect.map(CurrentTask, (task) => {
      if (task === undefined) return read(after);
      const { shift } = task;
      let last = task.closedStreams === 0 ? (shift.after ?? after) : after;
      task.openStreams += 1;
      return read(last).pipe(
        Stream.interruptWhen(Deferred.await(shift.over)),
        Stream.filter(({ sequence }) => shift.through === undefined || sequence <= shift.through),
        Stream.map((event) => {
          last = event.sequence;
          return event;
        }),
        // What the interruption cut off is in the log.
        Stream.concat(
          Stream.suspend(() =>
            shift.through === undefined ? Stream.empty : read(last, shift.through),
          ),
        ),
        Stream.ensuring(
          Effect.sync(() => {
            task.openStreams -= 1;
            task.closedStreams += 1;
            if (task.openStreams === 0) Deferred.doneUnsafe(task.streamsClosed, Exit.void);
          }),
        ),
      );
    }),
  );

/**
 * Runs `effect` until this shift is over, for work the next generation takes up when its shift
 * starts. Asked for later, by a request this generation still answers, it runs to its end.
 */
export const duringShift = <R>(effect: Effect.Effect<void, never, R>) =>
  Effect.flatMap(Duty, (duty) =>
    duty?.shift === undefined
      ? busy(effect)
      : Effect.raceFirst(effect, Deferred.await(duty.shift.over)),
  );

/** Whether another generation already started this process. */
export const isSuccessor = Effect.map(Duty, (duty) => duty !== undefined && !duty.first);

/** Reports this generation ready to take over, and waits until it does. */
export const standBy = Effect.flatMap(Duty, (duty) =>
  duty === undefined
    ? Effect.void
    : Effect.andThen(Deferred.succeed(duty.standingBy, undefined), awaitShift(duty)).pipe(
        Effect.asVoid,
      ),
);
