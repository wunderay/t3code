import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type DatabaseMigrationProgress,
  type ServerConfig,
  ServerStartupStatus,
} from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, type M as MessageResolver } from "gt-i18n";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { connectionRoutes, routeHttpBaseUrl } from "../connection/routes.ts";
import { type MarkedText, resolveMarkedText } from "../errors/translatable.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  nudgeReconnectDuringUpdateRestart,
  SERVER_UPDATE_RESUME_TIMEOUT,
  ServerUpdateResumeTimeoutError,
  serverUpdateStateAtom,
  type ServerUpdateState,
} from "./server.ts";

const TOO_LONG_MS = Duration.toMillis(SERVER_UPDATE_RESUME_TIMEOUT);
const SLOW_MS = 2 * 60_000;
// Below this a wait is not worth a screen, and a reconnect has not yet said what it came back as.
const SETTLE_MS = 500;
const NOTICE_RECONNECT_INTERVAL = Duration.seconds(5);
// A timer this late did not run late: the device slept.
const SLEPT_MS = 5_000;

/** What a machine's connection means while its server is being replaced. */
type UpdatingConnection = "connected" | "restarting" | "offline" | "refused";

export interface UpdatingMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: UpdatingConnection;
  readonly serverVersion: string | null;
  /** The update this client started. */
  readonly ownUpdate: ServerUpdateState;
  /** The version an update started anywhere is installing, as the server told this client. */
  readonly notice: string | null;
}

/** Holds only what can be said in the person's language; the rest is a code for whoever looks into it. */
interface UpdateFailure {
  readonly i18nMessage?: MarkedText;
}

/**
 * One machine's update, from its handoff until the server is back or the person has read why not.
 * A finished or hidden run stays while its machine still holds the notice that started it, so that
 * the same update cannot start over.
 */
export interface ServerUpdateRun {
  /** Tells a retry from the run it retries. */
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly own: boolean;
  readonly fromVersion: string | null;
  readonly targetVersion: string;
  readonly connection: UpdatingConnection;
  readonly connectionSince: number;
  /** The updating screen was up when the server was last away. Only then is a failure news. */
  readonly shown: boolean;
  readonly slept: boolean;
  /** The person closed its screen. */
  readonly hidden: boolean;
  readonly failure: UpdateFailure | null;
}

export interface ServerUpdateScreen {
  readonly kind: "updating" | "failed";
  readonly runId: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly fromVersion: string | null;
  readonly targetVersion: string;
  /** Up for so long that the person needs to hear it is still normal. */
  readonly slow: boolean;
  /** Why it failed, or null when all that is known is that the old version is back. */
  readonly failure: UpdateFailure | null;
}

interface UpdateRunInput {
  readonly machines: ReadonlyArray<UpdatingMachine>;
  /** The run whose screen the person closed last. */
  readonly hiddenRunId: string | null;
  readonly now: number;
}

function startRun(machine: UpdatingMachine, now: number): ServerUpdateRun | null {
  const own = machine.ownUpdate.status === "running" ? machine.ownUpdate : null;
  const targetVersion = own === null ? machine.notice : own.targetVersion;
  // Until the handoff the old server still answers.
  if (targetVersion === null || (own !== null && own.stage !== "resuming")) return null;
  return {
    id: `${machine.environmentId}:${now}`,
    environmentId: machine.environmentId,
    label: machine.label,
    own: own !== null,
    fromVersion: own?.fromVersion ?? machine.serverVersion,
    targetVersion,
    connection: machine.connection,
    connectionSince: now,
    shown: false,
    slept: false,
    hidden: false,
    failure: null,
  };
}

function continueRun(
  previous: ServerUpdateRun,
  machine: UpdatingMachine,
  now: number,
): ServerUpdateRun | null {
  const own = machine.ownUpdate;
  if (
    (machine.serverVersion !== null && machine.serverVersion !== previous.fromVersion) ||
    (own.status === "running" && (own.stage !== "resuming" || !previous.own))
  ) {
    return null;
  }
  const unread = previous.shown && !previous.hidden;
  const over = !unread && machine.connection === "connected" && machine.notice === null;
  if (previous.failure !== null) return over ? null : previous;

  const fail = (failure: UpdateFailure) => (over ? null : { ...previous, failure });
  if (previous.own && own.status !== "running") {
    // Its limit may have run out in that sleep. The next connection says how the update ended.
    const overslept = previous.slept && machine.connection !== "connected";
    if (!overslept) return own.status === "failed" ? fail(own) : null;
    if (machine.notice === null) return null;
  }

  const connectionSince =
    machine.connection === previous.connection ? previous.connectionSince : now;
  const elapsed = now - connectionSince;
  const restarting = machine.connection === "restarting";
  if (
    machine.connection === "connected" &&
    !previous.own &&
    machine.notice === null &&
    elapsed >= SETTLE_MS
  ) {
    // The version that announced the update is back without it.
    return previous.fromVersion === previous.targetVersion ? null : fail({});
  }
  if (restarting && elapsed >= TOO_LONG_MS) {
    return fail(new ServerUpdateResumeTimeoutError(previous));
  }
  return {
    ...previous,
    label: machine.label,
    own: own.status === "running",
    connection: machine.connection,
    connectionSince,
    shown: previous.shown && machine.connection !== "refused",
  };
}

/** The update the person waits for: its machine was the last to leave, and the app usable until then. */
function awaitedRun(runs: ReadonlyArray<ServerUpdateRun>, machines: UpdateRunInput["machines"]) {
  if (machines.some(({ connection }) => connection === "connected")) return null;
  return runs
    .filter((run) => run.connection === "restarting" && run.failure === null && !run.hidden)
    .reduce<ServerUpdateRun | null>(
      (last, run) => (last !== null && last.connectionSince > run.connectionSince ? last : run),
      null,
    );
}

/** Follows each machine's update. Holds every rule for when a screen appears and how it ends. */
export function nextServerUpdateRuns(
  previous: ReadonlyArray<ServerUpdateRun>,
  { machines, hiddenRunId, now }: UpdateRunInput,
): ReadonlyArray<ServerUpdateRun> {
  const closing = previous.some((run) => run.id === hiddenRunId && !run.hidden);
  const runs = machines.flatMap((machine) => {
    const run = previous.find((entry) => entry.environmentId === machine.environmentId);
    if (run === undefined) return startRun(machine, now) ?? [];
    // Closing a screen must not bring up that of another machine that is away as well.
    const hidden =
      run.hidden ||
      run.id === hiddenRunId ||
      (closing && run.failure === null && run.connection !== "connected");
    return continueRun({ ...run, hidden }, machine, now) ?? startRun(machine, now) ?? [];
  });
  const awaited = awaitedRun(runs, machines);
  return runs.map((run) =>
    run.connection === "restarting" && run.failure === null
      ? { ...run, shown: run === awaited && now - run.connectionSince >= SETTLE_MS }
      : run,
  );
}

function runScreen(run: ServerUpdateRun, now: number): ServerUpdateScreen | null {
  if (run.hidden || (run.failure !== null && !run.shown)) return null;
  const elapsed = now - run.connectionSince;
  const updating =
    run.shown &&
    (run.connection === "restarting" || (run.connection === "connected" && elapsed < SETTLE_MS));
  if (run.failure === null && !updating) return null;
  return {
    kind: run.failure === null ? "updating" : "failed",
    runId: run.id,
    environmentId: run.environmentId,
    label: run.label,
    fromVersion: run.fromVersion,
    targetVersion: run.targetVersion,
    slow: run.failure === null && run.connection === "restarting" && elapsed >= SLOW_MS,
    failure: run.failure,
  };
}

export function serverUpdateScreen(
  runs: ReadonlyArray<ServerUpdateRun>,
  now: number,
): ServerUpdateScreen | null {
  const screens = runs.flatMap((run) => runScreen(run, now) ?? []);
  return screens.find(({ kind }) => kind === "failed") ?? screens[0] ?? null;
}

/** The run as it was before the device slept, as nobody waited for the server meanwhile. */
const wakeRun = (run: ServerUpdateRun, sleptMs: number): ServerUpdateRun => ({
  ...run,
  connectionSince: run.connectionSince + sleptMs,
  slept: true,
});

/** Milliseconds until time alone changes the run or its screen. */
function nextWake(run: ServerUpdateRun, now: number): number {
  if (run.failure !== null || run.connection === "offline" || run.connection === "refused") {
    return Infinity;
  }
  const elapsed = now - run.connectionSince;
  const next = (
    run.connection === "connected" ? [SETTLE_MS] : [SETTLE_MS, SLOW_MS, TOO_LONG_MS]
  ).find((at) => at > elapsed);
  return next === undefined ? Infinity : next - elapsed;
}

function updatingConnection(state: SupervisorConnectionState): UpdatingConnection {
  switch (state.phase) {
    case "connected":
      return "connected";
    case "offline":
      return "offline";
    case "blocked":
      // A server that is still starting can refuse a session it will accept in a moment.
      return state.lastFailure?.reason === "authentication" ? "restarting" : "refused";
    case "available":
    case "connecting":
    case "backoff":
      return "restarting";
  }
}

interface ServerUpdateScreenDetail {
  /** The database upgrade the machine is running. */
  readonly step: DatabaseMigrationProgress | null;
  /** The machine picks its agents' work up again afterwards. */
  readonly continues: boolean;
}

/** What an update screen says, in the same words on every client. */
export interface UpdateScreenText {
  readonly title: string;
  readonly versions?: string;
  readonly step?: { readonly label: string; readonly done: number };
  readonly lines: ReadonlyArray<string>;
}

export const updateVersionsText = (from: string | null, to: string) =>
  from === null || from === to ? to : `${from} → ${to}`;

export const stillOnVersionText = (machine: string, version: string) =>
  msg`${{ machine }} is still on version ${{ version }}.`;

export function serverUpdateScreenText(
  screen: ServerUpdateScreen,
  { step, continues }: ServerUpdateScreenDetail,
  resolve: MessageResolver,
): UpdateScreenText & { readonly action: string } {
  if (screen.kind === "failed") {
    return {
      title: resolve(msg("The update did not finish")),
      lines: [
        screen.failure?.i18nMessage
          ? resolveMarkedText(screen.failure.i18nMessage, resolve)
          : resolve(stillOnVersionText(screen.label, screen.fromVersion ?? "")),
      ],
      action: resolve(msg("Back to T3 Code")),
    };
  }
  return {
    title: resolve(msg("T3 Code is updating")),
    versions: updateVersionsText(screen.fromVersion, screen.targetVersion),
    ...(step === null
      ? {}
      : {
          step: {
            label: resolve(msg`Step ${{ current: step.current }} of ${{ total: step.total }}`),
            done: (step.current - 1) / step.total,
          },
        }),
    lines: [
      resolve(msg`${{ machine: screen.label }} is restarting. T3 Code reconnects by itself.`),
      ...(continues ? [resolve(msg("Agents continue afterwards."))] : []),
      ...(screen.slow ? [resolve(msg("This can take a while with a lot of chat history."))] : []),
    ],
    action: resolve(msg("Hide")),
  };
}

const decodeStartupStatus = Schema.decodeUnknownOption(ServerStartupStatus);

/** The database upgrade a starting server answers with until it serves, else null. */
const readStartupStep = (httpBaseUrl: string) =>
  HttpClient.get(new URL("/.well-known/t3/environment", httpBaseUrl), {
    acceptJson: true,
  }).pipe(
    Effect.flatMap((response) => (response.status === 503 ? response.json : Effect.succeed(null))),
    Effect.map((body): DatabaseMigrationProgress | null =>
      Option.getOrNull(Option.map(decodeStartupStatus(body), ({ migration }) => migration)),
    ),
    Effect.orElseSucceed(() => null),
    // Trace headers make a browser ask first from another origin, which a starting server refuses.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provide(FetchHttpClient.layer),
  );

/**
 * The full-screen notice for a server that is away because it is being updated. Mount
 * `screenAtom` only once an update has started; idle clients should not create these.
 */
export function createServerUpdateScreenAtoms<E, RetryE>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>;
  readonly configValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly settingsValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerSettings | null>;
  readonly retryNow: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) => Effect.Effect<unknown, RetryE>;
}) {
  const hiddenRunIdAtom = Atom.make<string | null>(null);

  const machinesAtom = Atom.make((get) =>
    [...get(input.catalogValueAtom).entries].flatMap(
      ([environmentId, entry]): UpdatingMachine[] => {
        if (!entry.enabled || entry.unsupportedReason !== undefined) return [];
        const config = get(input.configValueAtom(environmentId));
        return [
          {
            environmentId,
            label: entry.target.label,
            connection: updatingConnection(
              AsyncResult.getOrElse(
                get(input.stateAtom(environmentId)),
                () => AVAILABLE_CONNECTION_STATE,
              ),
            ),
            serverVersion: config?.environment.serverVersion ?? null,
            ownUpdate: get(serverUpdateStateAtom(environmentId)),
            notice: config?.serverUpdateNotice ?? null,
          },
        ];
      },
    ),
  );

  // The client that started an update already retries for it; backoff would leave the others
  // waiting up to five minutes after the server is back.
  const reconnectAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      get.addFinalizer(
        Effect.runCallback(
          nudgeReconnectDuringUpdateRestart({
            stateChanges: AtomRegistry.toStream(get.registry, input.stateAtom(environmentId)).pipe(
              Stream.map((state) => AsyncResult.getOrElse(state, () => AVAILABLE_CONNECTION_STATE)),
            ),
            retryNow: input.retryNow(get.registry, environmentId).pipe(Effect.ignoreCause),
            interval: NOTICE_RECONNECT_INTERVAL,
          }),
        ),
      );
    }),
  );

  interface Followed {
    readonly runs: ReadonlyArray<ServerUpdateRun>;
    readonly screen: ServerUpdateScreen | null;
    readonly at: number;
    readonly wakeAt: number;
  }
  const followedAtom = Atom.make((get): Followed => {
    // oxlint-disable-next-line effecttsgo/global-date -- Atoms are read outside an Effect runtime.
    const now = Date.now();
    const previous = Option.getOrNull(get.self<Followed>());
    const slept = previous !== null && now - previous.wakeAt > SLEPT_MS;
    const runs = nextServerUpdateRuns(
      slept ? previous.runs.map((run) => wakeRun(run, now - previous.at)) : (previous?.runs ?? []),
      { machines: get(machinesAtom), hiddenRunId: get(hiddenRunIdAtom), now },
    );
    for (const run of runs) {
      if (!run.own && run.failure === null && run.connection === "restarting") {
        get(reconnectAtom(run.environmentId));
      }
    }
    const wake = Math.min(...runs.map((run) => nextWake(run, now)));
    if (wake !== Infinity) {
      // oxlint-disable-next-line effecttsgo/global-timers -- Mirrors `Atom.withRefresh`, outside an Effect runtime.
      const handle = setTimeout(() => get.refreshSelf(), wake);
      get.addFinalizer(() => clearTimeout(handle));
    }
    return { runs, screen: serverUpdateScreen(runs, now), at: now, wakeAt: now + wake };
  });

  const screenAtom = Atom.make((get) => get(followedAtom).screen).pipe(
    Atom.withLabel("server-update-screen"),
  );

  const startupStepAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) => {
        const entry = get(input.catalogValueAtom).entries.get(environmentId);
        const httpBaseUrl =
          entry === undefined
            ? undefined
            : connectionRoutes(entry)
                .map(routeHttpBaseUrl)
                .find((url) => url !== null);
        return httpBaseUrl === undefined || httpBaseUrl === null
          ? Stream.empty
          : Stream.fromEffectSchedule(readStartupStep(httpBaseUrl), Schedule.spaced("2 seconds"));
      },
      { initialValue: null as DatabaseMigrationProgress | null },
    ),
  );

  const detailAtom = Atom.make((get): ServerUpdateScreenDetail => {
    const screen = get(screenAtom);
    if (screen?.kind !== "updating") return { step: null, continues: false };
    return {
      step: AsyncResult.getOrElse(get(startupStepAtom(screen.environmentId)), () => null),
      continues:
        get(input.settingsValueAtom(screen.environmentId))?.continueThreadsAfterServerUpdate ===
        true,
    };
  }).pipe(Atom.withLabel("server-update-screen-detail"));

  return {
    screenAtom,
    /** Set to a screen's `runId` to close it, updating or failed. A retry shows its own. */
    hiddenRunIdAtom,
    /** Asks the starting server for its step while the screen is up, so mount it only then. */
    detailAtom,
  };
}
