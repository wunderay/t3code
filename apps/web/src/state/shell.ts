import {
  AVAILABLE_CONNECTION_STATE,
  connectionGaveUp,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import {
  createEnvironmentShellAtoms,
  createEnvironmentSnapshotAtom,
  createShellEnvironmentAtoms,
  type EnvironmentShellState,
  type EnvironmentShellStatus,
  FAILED,
  LOADING,
  nextLoadStep,
} from "@t3tools/client-runtime/state/shell";
import {
  type EnvironmentCatalogState,
  enabledEnvironmentIds,
} from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { isHostedStaticApp } from "../hostedPairing";
import { isLocalEnvironmentDisabled } from "../localEnvironment";

export const shellEnvironment = createShellEnvironmentAtoms(connectionAtomRuntime);
export const environmentShell = createEnvironmentShellAtoms(connectionAtomRuntime);
export const environmentSnapshotAtom = createEnvironmentSnapshotAtom(environmentShell.stateAtom);

const NO_SHELL_STATUS_ATOM = Atom.make<EnvironmentShellStatus | null>(null).pipe(
  Atom.withLabel("web-environment-shell-status:none"),
);
const NO_SHELL_SNAPSHOT_ATOM = Atom.make(false).pipe(
  Atom.withLabel("web-environment-shell-has-snapshot:none"),
);

export function useEnvironmentShellStatus(
  environmentId: EnvironmentId | null,
): EnvironmentShellStatus | null {
  return useAtomValue(
    environmentId === null ? NO_SHELL_STATUS_ATOM : environmentShell.statusAtom(environmentId),
  );
}

export function useEnvironmentShellHasSnapshot(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null
      ? NO_SHELL_SNAPSHOT_ATOM
      : environmentShell.hasSnapshotAtom(environmentId),
  );
}

let previousLiveEnvironmentIds: ReadonlySet<EnvironmentId> = new Set();
/** Environments whose threads reflect the server now, not a cache or a resync in flight. */
export const liveShellEnvironmentIdsAtom = Atom.make((get) => {
  const next = new Set<EnvironmentId>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    if (get(environmentShell.statusAtom(environmentId)) === "live") next.add(environmentId);
  }
  if (
    next.size === previousLiveEnvironmentIds.size &&
    [...next].every((environmentId) => previousLiveEnvironmentIds.has(environmentId))
  ) {
    return previousLiveEnvironmentIds;
  }
  previousLiveEnvironmentIds = next;
  return next;
}).pipe(Atom.withLabel("web-live-shell-environment-ids"));

function connectionOf(
  get: Atom.AtomContext,
  environmentId: EnvironmentId,
): SupervisorConnectionState {
  return AsyncResult.getOrElse(
    get(environmentCatalog.stateAtom(environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );
}

export { FAILED, LOADING };

/**
 * How far the wait for a machine's data has come. The lowest of several machines is the answer
 * they give together, and from `FAILED` up the wait is over. `PARTIAL` and `UNDISCOVERED`: some
 * machines have answered, or the one this app belongs to is not even found.
 */
export const UNDISCOVERED = -1;
export const PARTIAL = 1;
export const UNREACHABLE = 4;
/** Only this proves that a list without anything in it is empty. */
export const KNOWN = 5;

/**
 * How the wait for an environment's live shell is going. A machine that cannot be reached stays
 * so while it retries; once it connects, its shell is on the way again.
 */
export const environmentShellWaitAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): number => {
    const shell = get(environmentShell.stateValueAtom(environmentId));
    if (shell.status === "live") return LOADING;
    const previous = Option.getOrElse(get.self<number>(), () => LOADING);
    const lost = previous === UNREACHABLE;
    return connectionGaveUp(connectionOf(get, environmentId), lost)
      ? UNREACHABLE
      : nextLoadStep(lost ? LOADING : previous, Option.getOrNull(shell.error));
  }).pipe(Atom.withLabel(`web-environment-shell-wait:${environmentId}`)),
);

/** What the machines together have told about their projects and threads. */
export const shellsAnswerAtom = Atom.make((get): number => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady || !catalogHasExpectedPrimary(catalog, expectsPrimaryEnvironment())) {
    return UNDISCOVERED;
  }
  const waits = Array.from(enabledEnvironmentIds(catalog), (environmentId) =>
    get(environmentShell.hasSnapshotAtom(environmentId))
      ? KNOWN
      : get(environmentShellWaitAtom(environmentId)),
  );
  const lowest = Math.min(KNOWN, ...waits);
  return lowest < FAILED ? (waits.includes(KNOWN) ? PARTIAL : LOADING) : lowest;
}).pipe(Atom.withLabel("web-shells-answer"));

export const allEnvironmentShellsBootstrappedAtom = Atom.make(
  (get) => get(shellsAnswerAtom) >= UNREACHABLE,
).pipe(Atom.withLabel("web-all-environment-shells-bootstrapped"));

// Catalog can precede primary discovery; an empty or incomplete catalog cannot prove absence.
function catalogIsComplete(
  catalog: EnvironmentCatalogState,
  requiresPrimaryEnvironment: boolean,
): boolean {
  if (!catalog.isReady || catalog.entries.size === 0) return false;
  return catalogHasExpectedPrimary(catalog, requiresPrimaryEnvironment);
}

function catalogHasExpectedPrimary(
  catalog: EnvironmentCatalogState,
  requiresPrimaryEnvironment: boolean,
): boolean {
  return (
    !requiresPrimaryEnvironment ||
    Array.from(catalog.entries.values()).some(
      (entry) => entry.target._tag === "PrimaryConnectionTarget",
    )
  );
}

export function createAllEnvironmentProjectSnapshotsReadyAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly requiresPrimaryEnvironment: boolean;
}) {
  return Atom.make((get) => {
    const catalog = get(input.catalogValueAtom);
    if (!catalogIsComplete(catalog, input.requiresPrimaryEnvironment)) return false;
    for (const environmentId of enabledEnvironmentIds(catalog)) {
      const shell = get(input.shellStateValueAtom(environmentId));
      if (shell.status !== "live" || Option.isNone(shell.snapshot)) return false;
    }
    return true;
  }).pipe(Atom.withLabel("web-all-environment-project-snapshots-ready"));
}

export const allEnvironmentProjectSnapshotsReadyAtom =
  createAllEnvironmentProjectSnapshotsReadyAtom({
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    shellStateValueAtom: environmentShell.stateValueAtom,
    requiresPrimaryEnvironment: expectsPrimaryEnvironment(),
  });

/** Hosted clients and desktops with the local environment disabled never discover a primary. */
export function expectsPrimaryEnvironment(): boolean {
  return !isHostedStaticApp() && !isLocalEnvironmentDisabled();
}

export const allReachableShellsLiveAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalogIsComplete(catalog, expectsPrimaryEnvironment())) return false;
  for (const environmentId of enabledEnvironmentIds(catalog)) {
    const shell = get(environmentShell.stateValueAtom(environmentId));
    if (shell.status === "live" && Option.isSome(shell.snapshot)) continue;
    if (!connectionGaveUp(connectionOf(get, environmentId))) return false;
  }
  return true;
}).pipe(Atom.withLabel("web-all-reachable-shells-live"));
