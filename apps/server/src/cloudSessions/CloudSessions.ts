import {
  type CloudEnvironmentListInput,
  type CloudEnvironmentListResult,
  type CloudSession,
  CloudSessionError,
  type CloudSessionForgetInput,
  type CloudSessionListResult,
  type CloudSessionStartInput,
  CloudSession as CloudSessionSchema,
  type CloudSessionStatus as Status,
} from "@t3tools/contracts/cloudSession";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerConfig } from "../config.ts";
import {
  SESSION_URL,
  makeSessionReader,
  sessionMetadata,
} from "../coordinator/cloud/claudeCloud.ts";
import * as ProcessRunner from "../processRunner.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ClaudeCloudClient from "./claudeCloudClient.ts";
import * as CloudEnvironments from "./cloudEnvironments.ts";
import * as CloudThreads from "./cloudThreads.ts";
import { CODEX_CLOUD_URL, makeRunTurn } from "./codexCloudExec.ts";

const POLL_INTERVAL = "1 minute";
const STORE_FILE = "cloud-sessions.json";

const Store = Schema.fromJsonString(Schema.Struct({ sessions: Schema.Array(CloudSessionSchema) }));
const encodeStore = Schema.encodeEffect(Store);
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);

const failure = (message: string, cause?: unknown) =>
  new CloudSessionError({ message, ...(cause === undefined ? {} : { cause }) });

const titleOf = (prompt: string) => {
  const line = prompt.trim().split(/\r?\n/, 1)[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};

/** Archived and failed as the session says; an idle worker has finished its turn. */
export const claudeStatus = (body: string): Status => {
  const metadata = sessionMetadata(body);
  if (!metadata) return "unknown";
  if (metadata.status === "archived") return "archived";
  if (metadata.status === "failed") return "failed";
  if (metadata.worker_status === "idle") return "finished";
  return "running";
};

interface State {
  readonly stored: ReadonlyArray<CloudSession>;
  readonly refreshedAt: number | null;
}

/** Claude sessions are read until they finish; a Codex run reports its own end. */
const isOpenClaude = (session: CloudSession) =>
  session.cloud === "claude" && (session.status === "running" || session.status === "unknown");

/**
 * Starts Claude Code cloud sessions and Codex cloud threads with an instance's own CLI and
 * sign-in, and lists them with the cloud threads T3 threads made. Claude's status is read
 * from the session; Codex's from the run that started it. Neither can be stopped from here.
 */
export class CloudSessions extends Context.Service<
  CloudSessions,
  {
    readonly list: Effect.Effect<CloudSessionListResult>;
    /** The list now and on every change; refreshes while anyone watches. */
    readonly watch: Stream.Stream<CloudSessionListResult>;
    readonly refresh: Effect.Effect<CloudSessionListResult>;
    readonly start: (
      input: CloudSessionStartInput,
    ) => Effect.Effect<CloudSession, CloudSessionError>;
    readonly forget: (input: CloudSessionForgetInput) => Effect.Effect<void, CloudSessionError>;
    /** The cloud environments Claude Code and Codex list for their sign-ins. */
    readonly environments: (
      input: CloudEnvironmentListInput,
    ) => Effect.Effect<CloudEnvironmentListResult>;
  }
>()("t3/cloudSessions/CloudSessions") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const reader = yield* makeSessionReader;
  const http = yield* HttpClient.HttpClient;
  const claude = yield* ClaudeCloudClient.make;
  const claudeThreads = yield* CloudThreads.make(config.stateDir, "claude");
  const runCodexTurn = yield* makeRunTurn;
  const codexThreads = yield* CloudThreads.make(config.stateDir, "codex");
  const scope = yield* Scope.Scope;
  const storePath = path.join(config.stateDir, STORE_FILE);

  const initial = yield* fs.readFileString(storePath).pipe(
    Effect.flatMap(Schema.decodeEffect(Store)),
    Effect.map((store) => store.sessions),
    Effect.orElseSucceed((): ReadonlyArray<CloudSession> => []),
  );
  const state = yield* SubscriptionRef.make<State>({ stored: initial, refreshedAt: null });
  const writeGate = yield* Semaphore.make(1);
  let watchers = 0;

  const snapshot = (value: State): CloudSessionListResult => ({
    sessions: value.stored.toSorted(
      (left, right) =>
        (right.startedAt ?? right.updatedAt ?? 0) - (left.startedAt ?? left.updatedAt ?? 0),
    ),
    refreshedAt: value.refreshedAt,
  });

  /** Changes the list and saves what was started here. */
  const update = (change: (value: State) => State) =>
    writeGate.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* SubscriptionRef.get(state);
        const after = change(before);
        yield* SubscriptionRef.set(state, after);
        if (after.stored !== before.stored)
          yield* encodeStore({ sessions: after.stored }).pipe(
            Effect.flatMap((contents) =>
              writeFileStringAtomically({ filePath: storePath, contents }),
            ),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.provideService(HostProcess.Platform, platform),
            Effect.catchCause((cause) =>
              Effect.logWarning("Cloud sessions could not be saved", cause),
            ),
          );
      }),
    );

  /** The instance's binary and environment; the ambient CLI when none is named. */
  const instanceLaunch = Effect.fn("CloudSessions.instanceLaunch")(function* (
    cloud: CloudSession["cloud"],
    instanceId: ProviderInstanceId | null | undefined,
  ) {
    const fallback = {
      binary: cloud === "claude" ? "claude" : "codex",
      env: environment,
      home: null as string | null,
    };
    if (!instanceId) return fallback;
    const instance = (yield* settings.getSettings.pipe(
      Effect.mapError((cause) => failure("Settings could not be read.", cause)),
    )).providerInstances[instanceId];
    const driver = cloud === "claude" ? "claudeAgent" : "codex";
    // The built-in instance shares its driver's id and has no saved entry.
    if (!instance && instanceId === driver) return fallback;
    if (!instance || instance.driver !== driver)
      return yield* failure(
        `${instanceId} is not a ${cloud === "claude" ? "Claude" : "Codex"} provider.`,
      );
    if (cloud === "claude") {
      const decoded = decodeClaudeSettings(instance.config ?? {});
      if (Option.isNone(decoded)) return fallback;
      const homePath = decoded.value.homePath
        ? yield* resolveClaudeHomePath(decoded.value).pipe(Effect.provideService(Path.Path, path))
        : null;
      return {
        binary: decoded.value.binaryPath || "claude",
        env: homePath ? { ...environment, CLAUDE_CONFIG_DIR: homePath } : environment,
        home: homePath,
      };
    }
    const decoded = decodeCodexSettings(instance.config ?? {});
    if (Option.isNone(decoded)) return fallback;
    const layout = yield* resolveCodexHomeLayout(decoded.value).pipe(
      Effect.provideService(Path.Path, path),
    );
    const homePath = layout.effectiveHomePath ?? null;
    return {
      binary: decoded.value.binaryPath || "codex",
      env: homePath ? { ...environment, CODEX_HOME: homePath } : environment,
      home: homePath,
    };
  });

  const claudeSession = Effect.fn("CloudSessions.claudeSession")(function* (session: CloudSession) {
    const sessionId = SESSION_URL.exec(session.url ?? "")?.[1];
    const launch = yield* instanceLaunch("claude", session.providerInstanceId).pipe(Effect.option);
    const configDir =
      Option.getOrUndefined(launch)?.home ??
      environment.CLAUDE_CONFIG_DIR ??
      path.join(home, ".claude");
    const token = sessionId ? yield* reader.readToken(configDir) : undefined;
    if (!sessionId || !token)
      return { ...session, problem: "No Claude sign-in token to read the session with." };
    const reply = yield* reader.readMetadata(sessionId, token).pipe(Effect.option);
    if (Option.isNone(reply)) return { ...session, problem: "Claude did not answer." };
    if (reply.value.status !== 200)
      return { ...session, problem: `Claude answered HTTP ${reply.value.status}.` };
    return {
      ...session,
      status: claudeStatus(reply.value.body),
      updatedAt: yield* Clock.currentTimeMillis,
      problem: null,
    };
  });

  const refreshUnsafe = Effect.gen(function* () {
    // Cloud threads T3 threads created are listed and followed like those started here.
    const threads = [
      ...(yield* claudeThreads.all).map((thread) => ({ thread, cloud: "claude" as const })),
      ...(yield* codexThreads.all).map((thread) => ({ thread, cloud: "codex" as const })),
    ];
    yield* update((value) => {
      const known = new Set(value.stored.map((session) => session.id));
      const added = threads
        .filter(({ thread }) => !known.has(thread.sessionId))
        .map(({ thread, cloud }): CloudSession => ({
          id: thread.sessionId,
          cloud,
          title: thread.title,
          url: thread.url,
          // A Codex thread's turns are followed in its T3 thread.
          status: cloud === "claude" ? "running" : "unknown",
          projectId: null,
          providerInstanceId: null,
          startedAt: thread.startedAt,
          updatedAt: thread.startedAt,
          problem: null,
        }));
      return added.length === 0 ? value : { ...value, stored: [...added, ...value.stored] };
    });
    const { stored } = yield* SubscriptionRef.get(state);
    const claude = new Map<string, CloudSession>();
    for (const session of stored)
      if (isOpenClaude(session)) claude.set(session.id, yield* claudeSession(session));
    const now = yield* Clock.currentTimeMillis;
    yield* update((value) => ({
      stored: value.stored.map((session) => claude.get(session.id) ?? session),
      refreshedAt: now,
    }));
  });
  const refreshGate = yield* Semaphore.make(1);
  const refresh = refreshGate
    .withPermits(1)(refreshUnsafe)
    .pipe(Effect.andThen(SubscriptionRef.get(state)), Effect.map(snapshot));

  const startClaude = Effect.fn("CloudSessions.startClaude")(function* (
    input: CloudSessionStartInput,
    cwd: string,
  ) {
    const launch = yield* instanceLaunch("claude", input.providerInstanceId);
    return yield* claude.create({
      launch,
      cwd,
      prompt: input.prompt,
      name: titleOf(input.prompt),
      model: input.model,
    });
  });

  /** Returns once Codex names the cloud thread; the run goes on and reports how it ended. */
  const startCodex = Effect.fn("CloudSessions.startCodex")(function* (
    input: CloudSessionStartInput,
    cwd: string,
  ) {
    const launch = yield* instanceLaunch("codex", input.providerInstanceId);
    const named = yield* Deferred.make<string>();
    let problem: string | undefined;
    const run = yield* runCodexTurn(runner, {
      launch,
      cwd,
      prompt: input.prompt,
      model: input.model,
      environment: input.environment,
      onEvent: (event) => {
        if (event.type === "thread.started" && event.thread_id)
          Deferred.doneUnsafe(named, Exit.succeed(event.thread_id));
        else if (event.type === "turn.failed") problem = event.error?.message;
        else if (event.type === "error") problem = event.message;
      },
    }).pipe(
      Effect.map(({ code, problem: stderr }) =>
        code === 0 && problem === undefined
          ? null
          : (problem ?? (stderr || `Codex exited with ${String(code)}.`)),
      ),
      Effect.catch((cause) => Effect.succeed(`Codex could not be run: ${cause.message}`)),
      Effect.forkIn(scope),
    );
    const first = yield* Effect.raceFirst(
      Deferred.await(named).pipe(Effect.map((id) => ({ id }))),
      Fiber.join(run).pipe(Effect.map((ended) => ({ ended }))),
    );
    if (!("id" in first))
      return yield* failure(`Codex cloud did not start the thread: ${first.ended ?? "no thread"}`);
    const ended = Effect.zipWith(
      Fiber.join(run),
      Clock.currentTimeMillis,
      (ending, now) => (session: CloudSession) => ({
        ...session,
        status: ending === null ? ("finished" as const) : ("failed" as const),
        updatedAt: now,
        problem: ending,
      }),
    );
    return { id: first.id, url: CODEX_CLOUD_URL, ended };
  });

  const start = Effect.fn("CloudSessions.start")(function* (input: CloudSessionStartInput) {
    const project = yield* projects.getById(input.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    if (!project) return yield* failure("The project was not found.");
    const { ended, ...started } =
      input.cloud === "claude"
        ? { ...(yield* startClaude(input, project.workspaceRoot)), ended: undefined }
        : yield* startCodex(input, project.workspaceRoot);
    const now = yield* Clock.currentTimeMillis;
    const session: CloudSession = {
      ...started,
      cloud: input.cloud,
      title: titleOf(input.prompt),
      status: "running",
      projectId: input.projectId,
      providerInstanceId: input.providerInstanceId ?? null,
      startedAt: now,
      updatedAt: now,
      problem: null,
    };
    yield* update((value) => ({
      ...value,
      stored: [session, ...value.stored.filter((item) => item.id !== session.id)],
    }));
    if (ended !== undefined)
      yield* ended.pipe(
        Effect.flatMap((finish) =>
          update((value) => ({
            ...value,
            stored: value.stored.map((item) => (item.id === session.id ? finish(item) : item)),
          })),
        ),
        Effect.forkIn(scope),
      );
    return session;
  });

  const forget = Effect.fn("CloudSessions.forget")(function* (input: CloudSessionForgetInput) {
    yield* update((value) => ({
      ...value,
      stored: value.stored.filter((item) => !(item.cloud === input.cloud && item.id === input.id)),
    }));
  });

  const environments = Effect.fn("CloudSessions.environments")(
    function* (input: CloudEnvironmentListInput) {
      const claudeList = Effect.gen(function* () {
        const launch = yield* instanceLaunch("claude", input.providerInstanceId).pipe(
          Effect.mapError((error) => error.message),
        );
        const configDir =
          launch.home ?? environment.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude");
        return yield* CloudEnvironments.listClaude({
          configDir,
          token: yield* reader.readToken(configDir),
        });
      });
      const codexList = Effect.gen(function* () {
        const launch = yield* instanceLaunch("codex", input.providerInstanceId).pipe(
          Effect.mapError((error) => error.message),
        );
        return yield* CloudEnvironments.listCodex(
          launch.home ?? environment.CODEX_HOME ?? path.join(home, ".codex"),
        );
      });
      const result = yield* Effect.result(input.cloud === "claude" ? claudeList : codexList);
      return result._tag === "Success"
        ? { environments: result.success, problems: [] }
        : { environments: [], problems: [{ cloud: input.cloud, message: result.failure }] };
    },
    (effect) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HttpClient.HttpClient, http),
      ),
  );

  const watch = Stream.unwrap(
    Effect.gen(function* () {
      watchers += 1;
      yield* refresh.pipe(Effect.ignore, Effect.forkDetach);
      return SubscriptionRef.changes(state).pipe(
        Stream.map(snapshot),
        Stream.ensuring(Effect.sync(() => (watchers -= 1))),
      );
    }),
  );

  // Sessions started here are followed until they finish, including after a restart.
  yield* forkParked(
    Effect.gen(function* () {
      const { stored } = yield* SubscriptionRef.get(state);
      if (watchers > 0 || stored.some(isOpenClaude))
        yield* refresh.pipe(Effect.ignoreCause({ log: true }));
    }).pipe(Effect.andThen(Effect.sleep(POLL_INTERVAL)), Effect.forever),
  );

  return CloudSessions.of({
    list: SubscriptionRef.get(state).pipe(Effect.map(snapshot)),
    watch,
    refresh,
    start,
    forget,
    environments,
  });
});

export const layer = Layer.effect(CloudSessions, make);
