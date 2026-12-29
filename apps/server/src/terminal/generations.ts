/**
 * The terminals of every server generation. One generation's manager owns the running shells: its
 * code reads their output and answers for them, whichever generation is asked. The generation that
 * goes on duty takes them over, so a new build changes that code while the shells run on.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- one id for the process, made once.
import * as NodeCrypto from "node:crypto";

import type { TerminalError, TerminalEvent, TerminalSummary } from "@t3tools/contracts/terminal";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import type { QuiescenceController } from "@t3tools/shared/Quiescence";
import type * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import * as Generation from "../hot/Generation.ts";
import type {
  DeliveredOutput,
  TerminalManager,
  TerminalMetadataChange,
  TerminalSessionState,
  TerminalViewer,
} from "./Manager.ts";

/** Who hears a shell. Replaced instead of subscribed again: then none of its output is lost. */
export interface ShellListener {
  onData: (data: string) => void;
  onExit: (event: PtyAdapter.PtyExitEvent) => void;
}

/** Outside the manager, so that a shell holds on to nothing of the one that started it. */
export const listen = (process: PtyAdapter.PtyProcess, listener: ShellListener) => ({
  unsubscribeData: process.onData((data) => listener.onData(data)),
  unsubscribeExit: process.onExit((event) => listener.onExit(event)),
});

/** A terminal as one manager gives it to another, which may run another build's code. */
export interface HandedTerminal {
  readonly session: Omit<TerminalSessionState, "history" | "pendingHistoryControlSequence">;
  readonly history: string;
  readonly pendingHistoryControlSequence: string;
  /** Resolves once the output it was already passing on has reached everyone. */
  readonly passedOn: Promise<unknown>;
}

/** What one manager does with the terminals it owns, for itself and for other generations. */
export interface TerminalOwner extends Omit<
  TerminalManager["Service"],
  "attachOutputStream" | "resyncStream" | "subscribe" | "subscribeMetadata"
> {
  readonly resync: (
    ...input: [
      ...Parameters<TerminalManager["Service"]["resyncStream"]>,
      delivered?: DeliveredOutput,
    ]
  ) => ReturnType<TerminalManager["Service"]["resyncStream"]>;
  readonly summaryOf: (threadId: string, terminalId: string) => TerminalSummary | undefined;
  readonly applySharedGrid: (
    threadId: string,
    terminalId: string,
  ) => Effect.Effect<void, TerminalError>;
  /** What must end before the terminals can change hands. */
  readonly calls: QuiescenceController;
  /** What this manager would hand over. It keeps the terminals until `letGo`. */
  readonly terminals: () => ReadonlyArray<HandedTerminal>;
  readonly letGo: () => void;
}

/**
 * What the managers of every generation share. Raise the version in `shared` with any change to it,
 * to `TerminalOwner` or to a field of `TerminalSessionState` that another build could not live with;
 * a field a session did not have before starts as in a new session.
 */
export interface Terminals {
  owner: TerminalOwner | undefined;
  readonly managerId: string;
  sessionGenerations: number;
  anonymousViewers: number;
  readonly eventListeners: Set<(event: TerminalEvent) => Effect.Effect<void>>;
  readonly sessionEventListeners: Map<string, Terminals["eventListeners"]>;
  readonly metadataListeners: Set<(change: TerminalMetadataChange) => void>;
  /** Close markers, only in memory so that unknown IDs recover after a server restart. */
  readonly closedSessionKeys: Set<string>;
  readonly viewers: Map<string, Map<string, TerminalViewer>>;
  readonly historyWrites: Semaphore.Semaphore;
  readonly input: TerminalInput;
}

/** What was typed into a shell and has not reached it. */
export interface TerminalInput {
  readonly activePastes: WeakMap<
    PtyAdapter.PtyProcess,
    {
      readonly owner: string;
      readonly finished: Deferred.Deferred<void>;
      lastWrite: number;
      readonly bracketed: boolean;
      trailingData: string;
    }
  >;
  /**
   * `true` once a shell reads raw; a Deferred while a write watches for that, which resolves
   * `false` when the shell is still reading whole lines at the deadline.
   */
  readonly firstInputs: WeakMap<PtyAdapter.PtyProcess, Deferred.Deferred<boolean> | true>;
  /** Shells whose first input already started a watch, so later short input skips it. */
  readonly watchedInputs: WeakSet<PtyAdapter.PtyProcess>;
  /** A held line resolves `true` once written; input typed after a failed one is dropped with it. */
  readonly heldLines: WeakMap<
    PtyAdapter.PtyProcess,
    {
      readonly written: Deferred.Deferred<boolean>;
      readonly cancel: Deferred.Deferred<void>;
      cancelled?: boolean;
    }
  >;
}

export const shared = Generation.kept(
  "terminals",
  2,
  Effect.sync((): Terminals => ({
    owner: undefined,
    managerId: NodeCrypto.randomUUID(),
    sessionGenerations: 0,
    anonymousViewers: 0,
    eventListeners: new Set(),
    sessionEventListeners: new Map(),
    metadataListeners: new Set(),
    closedSessionKeys: new Set(),
    viewers: new Map(),
    historyWrites: Semaphore.makeUnsafe(1),
    input: {
      activePastes: new WeakMap(),
      firstInputs: new WeakMap(),
      watchedInputs: new WeakSet(),
      heldLines: new WeakMap(),
    },
  })),
);

/** Whatever any generation is asked, the owner does. */
export const ownersService = (terminals: Terminals) => {
  const owner = () => {
    if (terminals.owner === undefined) throw new Error("No terminal manager has started.");
    return terminals.owner;
  };
  const call = <A, E, R>(use: (owner: TerminalOwner) => Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const current = owner();
      return current.calls.tracker.busy(use(current));
    });
  const resync: TerminalOwner["resync"] = (...input) => call((to) => to.resync(...input));
  return {
    open: (...input) => call((to) => to.open(...input)),
    getShell: (input) => call((to) => to.getShell(input)),
    attachStream: (...input) => call((to) => to.attachStream(...input)),
    observeStream: (...input) => call((to) => to.observeStream(...input)),
    resync,
    resyncStream: (input, listener, registerCleanup) => resync(input, listener, registerCleanup),
    // Input can wait for its shell, and goes on waiting while the terminals change hands.
    write: (...input) => Effect.suspend(() => owner().write(...input)),
    writeAuthorized: (...input) => Effect.suspend(() => owner().writeAuthorized(...input)),
    resize: (...input) => call((to) => to.resize(...input)),
    clear: (input) => call((to) => to.clear(input)),
    close: (input) => call((to) => to.close(input)),
    closeIdle: (input) => call((to) => to.closeIdle(input)),
    closeOnSettle: (input) => call((to) => to.closeOnSettle(input)),
    hasActiveSubprocess: (input) => call((to) => to.hasActiveSubprocess(input)),
    listMetadata: Effect.suspend(() => owner().listMetadata),
    summaryOf: (...terminal) => owner().summaryOf(...terminal),
    applySharedGrid: (...terminal) => call((to) => to.applySharedGrid(...terminal)),
  } satisfies Omit<TerminalOwner, "calls" | "terminals" | "letGo"> &
    Pick<TerminalManager["Service"], "resyncStream">;
};
