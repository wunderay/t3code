import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "../connection/model.ts";
import { isEnvironmentAuthorizationError } from "../rpc/client.ts";
import { parseThreadKey, threadKey } from "./entities.ts";

export const LOADING = 0;
export const FAILED = 3;

/**
 * The step of a load that retries by itself: `LOADING`, 1 as it fails, 2 as it tries again,
 * then `FAILED`. So one failure may be a blip, and a second, or a refusal, which is not retried,
 * ends the wait through the retries that follow: nothing on screen comes and goes with them.
 */
export function nextLoadStep(
  step: number,
  error: { readonly cause?: unknown; readonly repeated?: true } | null,
): number {
  if (error?.repeated || isEnvironmentAuthorizationError(error?.cause)) return FAILED;
  return step < FAILED && (step === 1) === !error ? step + 1 : step;
}

/**
 * Whether a query's first answer is still to come, so that an empty list may yet fill. Refetching
 * a known answer is no such wait, nor is the retry of a machine that is not connected.
 */
export const awaitsFirstAnswer = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
  connected = true,
): boolean =>
  result._tag === "Initial" ||
  (connected && result.waiting && Option.isNone(AsyncResult.value(result)));

/**
 * An atom's `RetriedFailure`: once `nextLoadStep` ends the wait for a first value, the atom shows
 * why until one comes. A value it already has stays.
 */
export function showRetriedFailure(get: Atom.AtomContext) {
  let step = LOADING;
  return (cause: Cause.Cause<unknown>, final = false) =>
    Effect.sync(() => {
      if (step === FAILED) return;
      step = final
        ? FAILED
        : nextLoadStep(nextLoadStep(step, null), { cause: Cause.squash(cause) });
      const shown = get.self<AsyncResult.AsyncResult<unknown, unknown>>();
      if (step === FAILED && Option.isNone(Option.flatMap(shown, AsyncResult.value))) {
        get.setSelf(AsyncResult.failure(cause));
      }
    });
}

const DISCONNECTED = -2;
/** Refused by the connection that is being opened. */
const REFUSED = -1;

interface Load {
  readonly status: string;
  readonly error: Option.Option<{ readonly cause?: unknown }>;
}

/**
 * The `nextLoadStep` of what a machine syncs while it is connected, below `LOADING` otherwise. A
 * new connection starts a new wait, in which an error kept from the last one does not count, and
 * so does a sync that went live. A connection reads from before it is ready, and a refusal then
 * counts too: nothing tries again, and the shell clears it once connected.
 */
function createLoadStepAtom<E>(
  connectionAtom: Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>,
  read: (get: Atom.AtomContext) => Load,
) {
  let kept: object | null = null;
  return Atom.make((get): number => {
    const load = read(get);
    const latest = Option.getOrNull(load.error);
    const phase = Option.getOrNull(AsyncResult.value(get(connectionAtom)))?.phase;
    const previous = Option.getOrElse(get.self<number>(), () => DISCONNECTED);
    if (phase !== "connected" && (phase !== "connecting" || previous >= LOADING)) kept = latest;
    const error = latest === kept ? null : latest;
    if (phase === "connecting") {
      return previous === REFUSED || isEnvironmentAuthorizationError(error?.cause)
        ? REFUSED
        : DISCONNECTED;
    }
    if (phase !== "connected") return DISCONNECTED;
    if (load.status === "live") return LOADING;
    return previous === REFUSED ? FAILED : nextLoadStep(Math.max(previous, LOADING), error);
  });
}

/** Each machine's step in loading its thread list. */
export const createShellLoadStepAtom = <E>(
  connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>,
  shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<Load>,
) =>
  Atom.family((environmentId: EnvironmentId) =>
    createLoadStepAtom(connectionStateAtom(environmentId), (get) =>
      get(shellStateAtom(environmentId)),
    ),
  );

/** The error that ended the wait for a thread's messages, held through the retries that follow. */
export function createThreadLoadErrorAtom<E, F extends { readonly cause?: unknown }>(
  connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>,
  details: {
    readonly statusAtom: (ref: ScopedThreadRef) => Atom.Atom<string>;
    readonly errorOptionAtom: (ref: ScopedThreadRef) => Atom.Atom<Option.Option<F>>;
  },
) {
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    const errorAtom = details.errorOptionAtom(ref);
    const stepAtom = createLoadStepAtom(connectionStateAtom(ref.environmentId), (get) => ({
      status: get(details.statusAtom(ref)),
      error: get(errorAtom),
    })).pipe(Atom.setIdleTTL(0));
    // Atom.make would run the error as an effect.
    return Atom.readable((get): F | null =>
      get(stepAtom) === FAILED
        ? Option.getOrElse(get(errorAtom), () => Option.getOrNull(get.self<F | null>()))
        : null,
    ).pipe(Atom.setIdleTTL(0));
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}
