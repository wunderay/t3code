/**
 * Runs new builds of T3 Code in place of the running one, each after a person approved exactly its
 * files. Every process starts with the installed version and then hands over to the build it ran
 * last, so a build that cannot start never keeps T3 Code from starting.
 */
import {
  type LiveBuild,
  LiveBuild as LiveBuildSchema,
  type LiveBuildAnswerInput,
  type LiveBuildChange,
  LiveBuildError,
  type LiveBuildStatus,
} from "@t3tools/contracts/liveBuilds";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as Duty from "./Duty.ts";
import * as Generation from "./Generation.ts";
import type { Build, Installed } from "./Handover.ts";
import { installedFolder } from "./installedApp.ts";
import { attempt, type BuildRefusedError, clientOf, copyBuild, loadBuild } from "./load.ts";

export class LiveBuilds extends Context.Service<
  LiveBuilds,
  {
    readonly status: Effect.Effect<LiveBuildStatus>;
    /** Copies the build in `folder`. It runs once `answer` approves it, or already has. */
    readonly request: (folder: string) => Effect.Effect<LiveBuild, LiveBuildError>;
    readonly answer: (input: LiveBuildAnswerInput) => Effect.Effect<void, LiveBuildError>;
    readonly rollback: Effect.Effect<LiveBuildStatus, LiveBuildError>;
  }
>()("t3/hot/LiveBuilds") {}

/** Shared by all generations: plain data. */
interface State {
  /** The last builds that ran, the running one last. Empty: the installed one runs. */
  applied: ReadonlyArray<LiveBuild>;
  change: LiveBuildChange | null;
  problem: string | null;
  /** Builds this process may still read files of. */
  readonly loaded: Set<string>;
  readonly listeners: Set<() => void>;
}

const Record = Schema.fromJsonString(
  Schema.Struct({
    /** Builds go with the installed version they were tried on. */
    version: Schema.String,
    applied: Schema.Array(LiveBuildSchema),
    /** Set while a start hands over to the last one. */
    starting: Schema.Boolean,
  }),
);
const encodeRecord = Schema.encodeEffect(Record);
const decodeRecord = Schema.decodeUnknownEffect(Record);

/** The running one and the one a rollback returns to. */
const KEPT_BUILDS = 2;
const TRIAL_TIMEOUT = "2 minutes";
export const TRIAL_PROBLEM = "T3 live trial: ";

const refuse = (reason: string) => Effect.fail(new LiveBuildError({ reason }));

const messageOf = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

/** What a trial needs, and nothing that leads to the user's accounts, services or agents. */
const trialEnvironment = (environment: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv => {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|ELECTRON_RUN_AS_NODE|LANG)$/i;
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([name]) => allowed.test(name))),
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_DISABLE_OPTIONAL_EGRESS: "true",
  };
};

export const liveFolder = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  return (yield* Path.Path).join(stateDir, "live");
});

/** Which builds the next start runs, or undefined without a readable record. */
const readRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(path.join(yield* liveFolder, "builds.json")).pipe(
    Effect.flatMap(decodeRecord),
    Effect.orElseSucceed(() => undefined),
  );
});

const writeRecord = Effect.fnUntraced(function* (record: typeof Record.Type) {
  const path = yield* Path.Path;
  yield* writeFileStringAtomically({
    filePath: path.join(yield* liveFolder, "builds.json"),
    contents: yield* encodeRecord(record),
  });
});

const windowProblem = (cause: string) => `The desktop window did not change. ${cause}`;

/**
 * `rollback` while no server runs. `next`: what the next start runs, null for the installed
 * version. The desktop window opens with its client, as the one it had may not draw the app.
 */
export const rollbackOffline = Effect.gen(function* () {
  const record = yield* readRecord;
  if (record === undefined) return yield* nothingToUndo;
  const applied = record.applied.slice(0, -1);
  const isApplied = record.applied.length > 0;
  if (isApplied) yield* writeRecord({ ...record, applied, starting: false });
  const next = applied.at(-1) ?? null;
  const live = yield* liveFolder;
  const client = (next && clientOf(live, next.hash)) ?? "bundled";
  // In this process: the CLI can be a single executable, which cannot run a script.
  const { isChanged, problem } = yield* Effect.promise(
    () => import("../../../../scripts/install-client-patch.ts"),
  ).pipe(
    Effect.flatMap(({ rollBackWindow }) => rollBackWindow(record.version, live, client)),
    Effect.map((isChanged) => ({ isChanged, problem: null })),
    Effect.catchCause((cause) =>
      Effect.succeed({ isChanged: true, problem: windowProblem(messageOf(cause)) }),
    ),
  );
  // A rollback that stopped halfway, or could not change the window, is finished by the next one.
  if (!isApplied && !isChanged) return yield* nothingToUndo;
  return { next, problem };
});

const nothingToUndo = refuse("The installed version of T3 Code is running, so nothing was undone.");

/** The steps that leave this process, for tests to replace. */
export interface Steps {
  /** Why the build cannot run, or undefined. */
  readonly trial: (build: LiveBuild) => Effect.Effect<string | undefined>;
  readonly load: (
    build: LiveBuild,
    installed: Installed,
  ) => Effect.Effect<Build, BuildRefusedError>;
  /** Gives the desktop app's window the client of `build`, or its own again. Why not, or null. */
  readonly showInWindow: (
    build: LiveBuild | null,
    replaced: LiveBuild | null,
  ) => Effect.Effect<string | null>;
}

export const makeSteps = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const runner = yield* ProcessRunner.ProcessRunner;
  const environment = yield* HostProcess.Environment;
  const executable = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  const live = yield* liveFolder;
  const installedVersion = (yield* Generation.Host)?.installed?.version ?? "";

  return {
    trial: Effect.fn("LiveBuilds.trial")(
      function* (build: LiveBuild) {
        // Resolved: macOS's temporary folder is behind a link.
        const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-trial-" }));
        const entry = isExecutable ? [] : [path.join(installedFolder(), "bin.mjs")];
        const { code, stdout, stderr } = yield* runner.run({
          command: executable,
          args: [...entry, "__live-trial", live, build.hash, home],
          cwd: home,
          env: trialEnvironment(environment, home),
          extendEnv: false,
          timeout: TRIAL_TIMEOUT,
          outputMode: "truncate",
        });
        if (code === 0) return undefined;
        const problem = stdout.split("\n").findLast((line) => line.startsWith(TRIAL_PROBLEM));
        return problem?.slice(TRIAL_PROBLEM.length) ?? `It stopped. ${stderr.trim().slice(-1000)}`;
      },
      Effect.scoped,
      Effect.catchCause((cause) => Effect.succeed(messageOf(cause))),
    ),
    load: (build, installed) => attempt(() => loadBuild(live, build.hash, installed)),
    showInWindow: Effect.fn("LiveBuilds.showInWindow")(
      function* (build: LiveBuild | null, replaced: LiveBuild | null) {
        const holder = build ?? replaced;
        const client = build === null ? "bundled" : clientOf(live, build.hash);
        if (config.mode !== "desktop" || !holder || client === undefined) return null;
        const { code, stderr } = yield* runner.run({
          command: executable,
          args: [
            path.join(live, holder.hash, "install-client-patch.mjs"),
            installedVersion,
            client,
          ],
          timeout: "1 minute",
        });
        return code === 0 ? null : stderr.trim().slice(-1000);
      },
      Effect.catchCause((cause) => Effect.succeed(messageOf(cause))),
      Effect.map((problem) => problem && windowProblem(problem)),
    ),
  } satisfies Steps;
});

export const make = Effect.fn("LiveBuilds.make")(function* (steps: Steps) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const { installed } = (yield* Generation.Host) ?? {};
  const live = yield* liveFolder;
  // `removeUnused` deletes what another request still copies.
  const copying = yield* Generation.kept("live build copies", 1, Semaphore.make(1));
  const events = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  const state = yield* Generation.kept(
    "live builds",
    1,
    Effect.sync((): State => ({
      applied: [],
      change: null,
      problem: null,
      loaded: new Set(),
      listeners: new Set(),
    })),
  );

  const read = (): LiveBuildStatus => ({
    running: state.applied.at(-1) ?? null,
    ...(state.applied.length === 0 ? {} : { before: state.applied.at(-2) ?? null }),
    change: state.change,
    problem: state.problem,
    finishing: installed?.finishing() ?? 0,
    oldThreads: installed?.oldThreads() ?? [],
  });
  const set = (next: Partial<Pick<State, "applied" | "change" | "problem">>) => {
    Object.assign(state, next);
    for (const listener of state.listeners) listener();
  };
  const changes = yield* Queue.sliding<void>(1);
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const listener = () => void Queue.offerUnsafe(changes, undefined);
      state.listeners.add(listener);
      installed?.onProgress.add(listener);
      listener();
      return listener;
    }),
    (listener) =>
      Effect.sync(() => {
        state.listeners.delete(listener);
        installed?.onProgress.delete(listener);
      }),
  );
  yield* Queue.take(changes).pipe(
    Effect.andThen(
      Effect.suspend(() => events.publish({ version: 1, type: "liveBuild", payload: read() })),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  /** Removes the copies nothing uses. A build's code stays loaded, and may read its files later. */
  const removeUnused = Effect.gen(function* () {
    const used = new Set([...state.applied.map(({ hash }) => hash), ...state.loaded]);
    if (state.change?.build) used.add(state.change.build.hash);
    for (const name of yield* fs.readDirectory(live)) {
      if (/^(new-.+|[0-9a-f]{64})$/.test(name) && !used.has(name)) {
        yield* fs.remove(path.join(live, name), { recursive: true });
      }
    }
  }).pipe(Effect.ignore({ log: true }));

  /**
   * Hands over to the last of `applied` in the background. That keeps this generation open: it is
   * not on duty afterwards. `resumed`: the desktop window has that build's client already.
   */
  const change = (
    { build, version, url, next }: Installed,
    applied: ReadonlyArray<LiveBuild>,
    {
      trial = Effect.undefined,
      resumed = false,
    }: {
      readonly trial?: Effect.Effect<string | undefined>;
      readonly resumed?: boolean;
    },
  ) => {
    const target = applied.at(-1) ?? null;
    const replaced = state.applied.at(-1) ?? null;
    return Effect.gen(function* () {
      // Not only once: an AppImage is in another folder at each start.
      yield* writeFileStringAtomically({ filePath: path.join(live, "installed"), contents: url });
      if (resumed) yield* writeRecord({ version, applied, starting: true });
      const problem = yield* trial;
      if (problem !== undefined) return yield* refuse(`The build failed its trial. ${problem}`);
      set({ change: { build: target, step: "handover" } });
      if (target !== null) state.loaded.add(target.hash);
      const nextBuild = target === null ? build : yield* steps.load(target, installed!);
      yield* attempt(() => next(nextBuild));
      set({ applied });
      yield* writeRecord({ version, applied, starting: false });
      const unshown = resumed ? null : yield* steps.showInWindow(target, replaced);
      set({ change: null, problem: unshown });
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.gen(function* () {
            if (resumed) yield* leaveOut(version, target);
            set({ change: null, problem: messageOf(cause) });
          }),
      ),
      // T3 Code is closing: the next start tries again.
      Effect.onInterrupt(() =>
        resumed
          ? writeRecord({ version, applied, starting: false }).pipe(Effect.ignore)
          : Effect.void,
      ),
      Duty.busy,
      Effect.provideContext(services),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  };

  /** The next start runs the installed version. */
  const leaveOut = Effect.fnUntraced(function* (version: string, build: LiveBuild | null) {
    yield* writeRecord({ version, applied: [], starting: false }).pipe(
      Effect.ignore({ log: true }),
    );
    yield* steps.showInWindow(null, build);
  });

  const needInstalled = Effect.suspend(() =>
    installed === undefined
      ? refuse("This server cannot swap its code while it runs.")
      : state.change !== null && state.change.step !== "approval"
        ? refuse("T3 Code is still busy with the last change. See t3 live status.")
        : Effect.succeed(installed),
  );
  const applyTrial = (from: Installed, build: LiveBuild) => {
    set({ change: { build, step: "trial" }, problem: null });
    const applied = [...state.applied, build].slice(-KEPT_BUILDS);
    return change(from, applied, { trial: steps.trial(build) });
  };

  const request = Effect.fn("LiveBuilds.request")(
    function* (folder: string) {
      yield* needInstalled;
      yield* fs.makeDirectory(live, { recursive: true });
      const copy = yield* attempt(() => copyBuild(folder, live));
      const { hash } = copy;
      // Another change may have begun meanwhile.
      const from = yield* needInstalled;
      if (state.applied.at(-1)?.hash === hash)
        return yield* refuse("That build is running already.");
      const build = { ...copy, folder };
      if (state.applied.some((approved) => approved.hash === hash)) yield* applyTrial(from, build);
      else {
        const asked = (state.change?.asked ?? 0) + 1;
        set({ change: { build, step: "approval", asked }, problem: null });
      }
      yield* removeUnused;
      return build;
    },
    Effect.catchTags({
      BuildRefusedError: ({ reason }) => refuse(reason),
      PlatformError: ({ message }) => refuse(message),
    }),
    copying.withPermits(1),
  );

  const answer = Effect.fn("LiveBuilds.answer")(function* ({
    hash,
    approve,
  }: LiveBuildAnswerInput) {
    const from = yield* needInstalled;
    const build = state.change?.build;
    if (!build || build.hash !== hash) return yield* refuse("That build no longer waits.");
    if (approve) yield* applyTrial(from, build);
    else set({ change: null, problem: "You did not allow the build." });
  });

  const rollback = Effect.gen(function* () {
    const from = yield* needInstalled;
    if (state.applied.length === 0) return yield* nothingToUndo;
    const applied = state.applied.slice(0, -1);
    set({ change: { build: applied.at(-1) ?? null, step: "handover" }, problem: null });
    yield* change(from, applied, {});
    return read();
  });

  /** Goes on with the build this T3 home ran last. */
  const resume = Effect.gen(function* () {
    const record = yield* readRecord;
    if (installed === undefined || record === undefined) return;
    const last = record.applied.at(-1);
    const problem =
      last === undefined
        ? undefined
        : record.version !== installed.version
          ? "T3 Code was updated, so your build no longer runs. Build it again from the new version."
          : record.starting
            ? "T3 Code stopped while it started your build, so the installed version runs. Apply the build again to retry."
            : undefined;
    if (last === undefined || problem !== undefined) {
      if (problem !== undefined) {
        yield* leaveOut(installed.version, last!);
        set({ problem });
      }
      return yield* removeUnused;
    }
    set({ change: { build: last, step: "handover" } });
    yield* change(installed, record.applied, { resumed: true });
  }).pipe(copying.withPermits(1));

  return {
    service: LiveBuilds.of({
      status: Effect.sync(read),
      request,
      answer,
      rollback,
    }),
    resume,
  };
});

export const layer = Layer.effect(
  LiveBuilds,
  Effect.gen(function* () {
    const { service, resume } = yield* make(yield* makeSteps);
    const { awaitReady } = yield* ServerLifecycleEvents.ServerLifecycleEvents;
    if (!(yield* Duty.isSuccessor)) {
      yield* awaitReady.pipe(Effect.andThen(resume), Effect.forkScoped);
    }
    return service;
  }),
).pipe(Layer.provide(ProcessRunner.layer));
