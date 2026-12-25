import { AgentStartup } from "@t3tools/shared/AgentScope";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type LocalModel,
  type LocalModelsState,
  type LocalModelStopInput,
  ProviderSetupError,
} from "@t3tools/contracts/providerSetup";
import { isCommandMissingCause } from "@t3tools/provider-core/server/snapshotProbe";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const OLLAMA_DEFAULT_PORT = "11434";
const PROBE_TIMEOUT = "2 seconds";
const START_TIMEOUT = "30 seconds";
// Large models read gigabytes from disk before they answer.
const LOAD_TIMEOUT = "5 minutes";
const REFRESH_INTERVAL = "15 seconds";
const STDERR_TAIL_CHARS = 2_000;

export const loopbackUrl = (value: string): URL | null => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && isLoopbackHost(url.hostname)
      ? url
      : null;
  } catch {
    return null;
  }
};

/** A blank server URL means T3 Code runs OpenCode itself, on this host. */
export const openCodeRunsOnThisHost = (serverUrl: string) =>
  serverUrl === "" || loopbackUrl(serverUrl) !== null;

/**
 * The Ollama server a provider's base URL points at, when it runs on this host.
 * Only a loopback URL qualifies, and only for a provider named for Ollama or on
 * Ollama's port, so another local runtime (LM Studio, llama.cpp) is left alone.
 */
export function localOllamaEndpoint(input: {
  readonly providerID: string;
  readonly baseUrl: string | undefined;
}): string | null {
  const url = input.baseUrl ? loopbackUrl(input.baseUrl) : null;
  // Ollama serves plain HTTP; T3 Code never starts one behind TLS.
  if (url === null || url.protocol !== "http:") return null;
  const port = url.port || OLLAMA_DEFAULT_PORT;
  if (!/ollama/i.test(input.providerID) && port !== OLLAMA_DEFAULT_PORT) return null;
  // localhost, 127.0.0.1 and [::1] may be distinct listeners, so the configured one is
  // kept; 0.0.0.0 is not an address a client can connect to on every platform.
  return `http://${url.hostname === "0.0.0.0" ? "127.0.0.1" : url.hostname}:${port}`;
}

/**
 * The server on this host behind a provider's base URL when it is not Ollama's, such as
 * llama-swap: T3 Code starts it with the instance's command and unloads its models when idle.
 */
export function localServerEndpoint(input: {
  readonly providerID: string;
  readonly baseUrl: string | undefined;
}): string | null {
  const url = input.baseUrl ? loopbackUrl(input.baseUrl) : null;
  return url === null || localOllamaEndpoint(input) !== null ? null : url.origin;
}

export interface OllamaEnsureInput {
  readonly instanceId: ProviderInstanceId;
  /** The model as the thread selects it. */
  readonly model: string;
  /** The model as Ollama names it. */
  readonly runtimeModel: string;
  readonly endpoint: string;
  readonly binaryPath: string;
  readonly environment?: NodeJS.ProcessEnv;
}

export interface LocalServerEnsureInput {
  readonly instanceId: ProviderInstanceId;
  /** The model as the thread selects it. */
  readonly model: string;
  /** The model as the server names it. */
  readonly runtimeModel: string;
  /** The OpenCode provider the server is configured as, which is what the user knows it by. */
  readonly runtime: string;
  readonly endpoint: string;
  /** Run when the endpoint does not answer; empty starts nothing. */
  readonly command: string;
  /** Minutes without a turn before the server's models are unloaded; 0 never unloads them. */
  readonly idleMinutes: number;
  /** Names the turn to `turnEnded`. */
  readonly turn: string;
  readonly environment?: NodeJS.ProcessEnv;
}

export class OllamaRuntime extends Context.Service<
  OllamaRuntime,
  {
    /** Starts Ollama if it is down, then loads the model, before a turn uses it. */
    readonly ensure: (input: OllamaEnsureInput) => Effect.Effect<void, ProviderSetupError>;
    /**
     * Starts the server behind a local endpoint that does not answer, before a turn uses it.
     * The server loads the model itself, on the turn's first request.
     */
    readonly ensureServer: (
      input: LocalServerEnsureInput,
    ) => Effect.Effect<void, ProviderSetupError>;
    /** The turn no longer uses its server: the idle unload waits from the last one's end. */
    readonly turnEnded: (turn: string) => Effect.Effect<void>;
    readonly state: Effect.Effect<LocalModelsState>;
    readonly changes: Stream.Stream<LocalModelsState>;
    /**
     * Unloads the model. With `stopServer`, also stops the server T3 Code started for it,
     * which ends any other client's use of that server; never a server it did not start.
     */
    readonly stop: (
      input: LocalModelStopInput,
    ) => Effect.Effect<LocalModelsState, ProviderSetupError>;
  }
>()("@t3tools/provider-opencode/server/OllamaRuntime") {}

interface TrackedModel {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly runtimeModel: string;
  readonly endpoint: string;
  readonly loaded: boolean;
  /** Set when the endpoint is a server's that is not Ollama. */
  readonly runtime?: string;
}

interface OwnedServer {
  readonly scope: Scope.Closeable;
}

interface ServerStart {
  readonly instanceId: ProviderInstanceId;
  readonly endpoint: string;
  /** Opens each failure's message. */
  readonly name: string;
  readonly missing: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly extendEnv: boolean;
  readonly ready: Effect.Effect<boolean>;
}

interface ServerUse {
  readonly turns: Set<string>;
  /** Raised when a turn starts or the last one ends, so an older idle wait unloads nothing. */
  generation: number;
  idleMinutes: number;
}

const OllamaError = Schema.Struct({ error: Schema.String });
const decodeOllamaError = Schema.decodeUnknownOption(Schema.fromJsonString(OllamaError));
const OllamaRunning = Schema.Struct({
  models: Schema.Array(Schema.Struct({ name: Schema.String })),
});
const decodeOllamaRunning = Schema.decodeUnknownOption(Schema.fromJsonString(OllamaRunning));
// llama-swap's list of the models it has loaded.
const ServerRunning = Schema.Struct({
  running: Schema.Array(Schema.Struct({ model: Schema.String })),
});
const decodeServerRunning = Schema.decodeUnknownOption(Schema.fromJsonString(ServerRunning));

const sameModel = (left: string, right: string) =>
  left === right || `${left}:latest` === right || left === `${right}:latest`;

// In a Windows path a backslash is never an escape and an apostrophe never a quote.
const splitWindowsCommand = (command: string) =>
  Array.from(command.matchAll(/(?:[^\s"]|"[^"]*")+/g), ([token]) => token.replaceAll('"', ""));

export const make = Effect.fn("OllamaRuntime.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const layerScope = yield* Scope.Scope;
  const locks = new Map<string, Semaphore.Semaphore>();
  // Per endpoint, so one server's slow start or unload does not hold up another's turns.
  const locked =
    (endpoint: string) =>
    <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.suspend(() => {
        const lock = locks.get(endpoint) ?? Semaphore.makeUnsafe(1);
        locks.set(endpoint, lock);
        return lock.withPermits(1)(effect);
      });
  let tracked: ReadonlyArray<TrackedModel> = [];
  const servers = new Map<string, OwnedServer>();
  const uses = new Map<string, ServerUse>();
  const stateRef = yield* SubscriptionRef.make<LocalModelsState>({ models: [] });

  const snapshot = (): LocalModelsState => ({
    models: tracked.map((entry): LocalModel => ({
      instanceId: entry.instanceId,
      model: entry.model,
      runtimeModel: entry.runtimeModel,
      loaded: entry.loaded,
      serverStartedByT3: servers.has(entry.endpoint),
      ...(entry.runtime === undefined ? {} : { runtime: entry.runtime }),
    })),
  });
  const publish = SubscriptionRef.updateSome(stateRef, (current) => {
    const next = snapshot();
    return JSON.stringify(current) === JSON.stringify(next) ? Option.none() : Option.some(next);
  });

  const setupError = (instanceId: ProviderInstanceId, operation: string, detail: string) =>
    new ProviderSetupError({ instanceId, operation, detail });

  const responding = (endpoint: string) =>
    http.get(`${endpoint}/api/version`).pipe(
      Effect.timeout(PROBE_TIMEOUT),
      Effect.map((response) => response.status === 200),
      Effect.orElseSucceed(() => false),
    );

  const readRunning = (endpoint: string) =>
    http.get(`${endpoint}/api/ps`).pipe(
      Effect.flatMap((response) => response.text),
      Effect.timeout(PROBE_TIMEOUT),
      Effect.map((text) =>
        decodeOllamaRunning(text).pipe((option) =>
          option._tag === "Some" ? option.value.models.map((model) => model.name) : null,
        ),
      ),
      Effect.orElseSucceed(() => null),
    );

  /** The models the server has loaded: none when it is not llama-swap, null when it is down. */
  const readServer = (endpoint: string) =>
    http.get(`${endpoint}/running`).pipe(
      Effect.flatMap((response) => response.text),
      Effect.timeout(PROBE_TIMEOUT),
      Effect.map((text) =>
        decodeServerRunning(text).pipe((option) =>
          option._tag === "Some" ? option.value.running.map((entry) => entry.model) : [],
        ),
      ),
      Effect.orElseSucceed(() => null),
    );

  const postGenerate = (endpoint: string, body: Record<string, unknown>) =>
    HttpClientRequest.post(`${endpoint}/api/generate`).pipe(
      HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
      http.execute,
      Effect.flatMap((response) =>
        response.status === 200
          ? Effect.void
          : response.text.pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((text) =>
                Effect.fail(
                  decodeOllamaError(text).pipe((option) =>
                    option._tag === "Some" ? option.value.error : `HTTP ${response.status}`,
                  ),
                ),
              ),
            ),
      ),
      Effect.mapError((cause) => (typeof cause === "string" ? cause : "Ollama did not answer")),
    );

  const closeServer = (endpoint: string) =>
    Effect.suspend(() => {
      const server = servers.get(endpoint);
      servers.delete(endpoint);
      return server === undefined ? Effect.void : Scope.close(server.scope, Exit.void);
    });

  const startServer = Effect.fn("OllamaRuntime.startServer")(function* (input: ServerStart) {
    yield* (yield* AgentStartup)("model-server");
    const scope = yield* Scope.fork(layerScope);
    const started = Effect.gen(function* () {
      const command = yield* resolveSpawnCommand(input.command, input.args, {
        env: input.env,
        extendEnv: input.extendEnv,
      });
      const child = yield* spawner
        .spawn(
          ChildProcess.make(command.command, command.args, {
            shell: command.shell,
            env: input.env,
            extendEnv: input.extendEnv,
          }),
        )
        .pipe(Effect.provideService(Scope.Scope, scope));
      // Only the child spawned here is ever signalled.
      yield* Scope.addFinalizer(
        scope,
        child.kill({ killSignal: "SIGTERM", forceKillAfter: "5 seconds" }).pipe(Effect.ignore),
      );
      let stderr = "";
      yield* child.stdout.pipe(Stream.runDrain, Effect.ignore, Effect.forkIn(scope));
      yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            stderr = `${stderr}${chunk}`.slice(-STDERR_TAIL_CHARS);
          }),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
      const exited = child.exitCode.pipe(
        Effect.flatMap((code) =>
          Effect.fail(
            `${input.name} exited before it was ready (exit code ${Number(code)})${
              stderr.trim() ? `: ${stderr.trim().split("\n").at(-1)}` : ""
            }`,
          ),
        ),
      );
      const ready = input.ready.pipe(
        Effect.filterOrFail(
          (up) => up,
          () => "not ready",
        ),
        Effect.retry(Schedule.spaced("250 millis")),
        Effect.timeoutOrElse({
          duration: START_TIMEOUT,
          orElse: () => Effect.fail(`${input.name} did not answer within ${START_TIMEOUT}`),
        }),
      );
      yield* Effect.raceFirst(ready, exited);
      servers.set(input.endpoint, { scope });
      // A server that exits on its own leaves nothing to stop.
      yield* child.exitCode.pipe(
        Effect.andThen(
          locked(input.endpoint)(
            Effect.suspend(() => {
              if (servers.get(input.endpoint)?.scope !== scope) return Effect.void;
              servers.delete(input.endpoint);
              tracked = tracked.filter((entry) => entry.endpoint !== input.endpoint);
              return publish;
            }),
          ),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
    });
    return yield* started.pipe(
      Effect.mapError((cause) =>
        typeof cause === "string"
          ? cause
          : isCommandMissingCause(cause)
            ? input.missing
            : `${input.name} could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
      // An interrupted start too: nothing else would stop its child before T3 Code exits.
      Effect.onError(() => Scope.close(scope, Exit.void)),
      Effect.mapError((detail) => setupError(input.instanceId, "start-local-model", detail)),
    );
  });

  const clearStartup = Effect.flatMap(AgentStartup, (report) => report(undefined));
  const ensure = Effect.fn("OllamaRuntime.ensure")(function* (input: OllamaEnsureInput) {
    yield* locked(input.endpoint)(
      Effect.gen(function* () {
        if (!(yield* responding(input.endpoint))) {
          // A server T3 started that stopped answering is replaced.
          yield* closeServer(input.endpoint);
          yield* startServer({
            instanceId: input.instanceId,
            endpoint: input.endpoint,
            name: "Ollama",
            missing: `Ollama is not installed, so ${input.runtimeModel} cannot start. Install it from ollama.com, or set Ollama's binary path in OpenCode's settings.`,
            command: input.binaryPath,
            args: ["serve"],
            env: { ...input.environment, OLLAMA_HOST: new URL(input.endpoint).host },
            extendEnv: input.environment === undefined,
            ready: responding(input.endpoint),
          });
        }
      }),
    );
    yield* (yield* AgentStartup)("model-load");
    yield* postGenerate(input.endpoint, { model: input.runtimeModel }).pipe(
      Effect.timeoutOrElse({
        duration: LOAD_TIMEOUT,
        orElse: () => Effect.fail("it did not finish loading in time"),
      }),
      Effect.mapError((reason) =>
        setupError(
          input.instanceId,
          "load-local-model",
          `Ollama could not load ${input.runtimeModel}: ${reason}`,
        ),
      ),
      Effect.onExit((exit) =>
        locked(input.endpoint)(
          Effect.suspend(() => {
            if (Exit.isFailure(exit)) return Effect.void;
            const entry: TrackedModel = {
              instanceId: input.instanceId,
              model: input.model,
              runtimeModel: input.runtimeModel,
              endpoint: input.endpoint,
              loaded: true,
            };
            tracked = [
              ...tracked.filter(
                (existing) =>
                  existing.instanceId !== input.instanceId || existing.model !== input.model,
              ),
              entry,
            ];
            return publish;
          }),
        ),
      ),
    );
  }, Effect.ensuring(clearStartup));

  // Ollama and llama-swap unload an idle model on their own; the state follows them. A model
  // a running turn is still loading stays listed.
  const refresh = Effect.fnUntraced(function* (endpoint: string) {
    const first = tracked.find((entry) => entry.endpoint === endpoint);
    if (first === undefined) return;
    const names = yield* (first.runtime === undefined ? readRunning : readServer)(endpoint);
    tracked = tracked.flatMap((entry) => {
      if (entry.endpoint !== endpoint) return [entry];
      const loaded = names?.some((name) => sameModel(entry.runtimeModel, name)) ?? false;
      return loaded || servers.has(endpoint) || uses.get(endpoint)?.turns.size
        ? [{ ...entry, loaded }]
        : [];
    });
    yield* publish;
  });

  const ensureServer = Effect.fn("OllamaRuntime.ensureServer")(function* (
    input: LocalServerEnsureInput,
  ) {
    const platform = yield* HostProcess.Platform;
    yield* locked(input.endpoint)(
      Effect.gen(function* () {
        let running = yield* readServer(input.endpoint);
        if (running === null) {
          if (input.command === "") return;
          yield* closeServer(input.endpoint);
          const [command = "", ...args] = (
            platform === "win32" ? splitWindowsCommand : tokenizeCliArgs
          )(input.command);
          const name = `The local model server at ${input.endpoint} (command: ${input.command})`;
          yield* startServer({
            instanceId: input.instanceId,
            endpoint: input.endpoint,
            name,
            missing: `${name} could not start: its program was not found.`,
            command,
            args,
            env: input.environment ?? {},
            extendEnv: input.environment === undefined,
            ready: readServer(input.endpoint).pipe(Effect.map((models) => models !== null)),
          }).pipe(Effect.onError(() => clearStartup));
          running = [];
        }
        const loaded = running.some((name) => sameModel(input.runtimeModel, name));
        // A cold server loads on the first prompt, without a separate ready notification.
        if (!loaded) yield* (yield* AgentStartup)("model-wait");
        const use = uses.get(input.endpoint) ?? { turns: new Set(), generation: 0, idleMinutes: 0 };
        uses.set(input.endpoint, use);
        use.turns.add(input.turn);
        use.generation += 1;
        use.idleMinutes = input.idleMinutes;
        tracked = [
          ...tracked.filter(
            (existing) =>
              existing.instanceId !== input.instanceId || existing.model !== input.model,
          ),
          {
            instanceId: input.instanceId,
            model: input.model,
            runtimeModel: input.runtimeModel,
            endpoint: input.endpoint,
            loaded,
            runtime: input.runtime,
          },
        ];
        yield* publish;
      }),
    );
  });

  const unloadServer = (endpoint: string) =>
    HttpClientRequest.post(`${endpoint}/api/models/unload`).pipe(
      http.execute,
      // llama-swap answers once the models' processes have ended.
      Effect.timeout(START_TIMEOUT),
      Effect.filterOrFail((response) => response.status === 200),
      Effect.mapError(() => "its server did not answer the request"),
    );

  const turnEnded = (turn: string) =>
    Effect.forEach(
      [...uses].filter(([, use]) => use.turns.delete(turn) && use.turns.size === 0),
      ([endpoint, use]) => {
        const generation = ++use.generation;
        return use.idleMinutes > 0
          ? Effect.sleep(Duration.minutes(use.idleMinutes)).pipe(
              Effect.andThen(
                locked(endpoint)(
                  Effect.suspend(() =>
                    use.generation === generation
                      ? unloadServer(endpoint).pipe(
                          // A server without llama-swap's API frees its memory only by
                          // ending, and only the one T3 Code started is T3 Code's to end.
                          Effect.catch(() => closeServer(endpoint)),
                          Effect.andThen(refresh(endpoint)),
                        )
                      : Effect.void,
                  ),
                ),
              ),
              Effect.forkIn(layerScope),
            )
          : Effect.void;
      },
      { discard: true },
    );

  const unload = (entry: TrackedModel) =>
    postGenerate(entry.endpoint, { model: entry.runtimeModel, keep_alive: 0 }).pipe(
      Effect.timeout(PROBE_TIMEOUT),
      Effect.mapError((reason) =>
        setupError(
          entry.instanceId,
          "stop-local-model",
          `Ollama could not unload ${entry.runtimeModel}: ${typeof reason === "string" ? reason : "it did not answer"}`,
        ),
      ),
    );

  // Ollama cannot tell which client uses a model, so stopping the server is only ever
  // the user's explicit choice, never a side effect of unloading.
  const stop = Effect.fn("OllamaRuntime.stop")(function* (input: LocalModelStopInput) {
    const find = () =>
      tracked.find(
        (candidate) => candidate.instanceId === input.instanceId && candidate.model === input.model,
      );
    const endpoint = find()?.endpoint;
    if (endpoint === undefined) return snapshot();
    yield* locked(endpoint)(
      Effect.gen(function* () {
        const entry = find();
        if (entry?.endpoint !== endpoint) return;
        const owned = servers.has(entry.endpoint);
        if (entry.runtime !== undefined) {
          yield* input.stopServer === true && owned
            ? closeServer(entry.endpoint)
            : unloadServer(entry.endpoint).pipe(
                Effect.mapError((reason) =>
                  setupError(
                    entry.instanceId,
                    "stop-local-model",
                    `${entry.runtimeModel} could not be unloaded: ${reason}`,
                  ),
                ),
              );
          yield* refresh(endpoint);
          return;
        }
        if (input.stopServer === true && owned) {
          const onServer = tracked.filter((candidate) => candidate.endpoint === entry.endpoint);
          for (const model of onServer) {
            if (model.loaded) yield* unload(model).pipe(Effect.ignore);
          }
          yield* closeServer(entry.endpoint);
          tracked = tracked.filter((candidate) => candidate.endpoint !== entry.endpoint);
        } else {
          if (entry.loaded) yield* unload(entry);
          // A server T3 Code started stays listed, so it can still be stopped.
          tracked = owned
            ? tracked.map((candidate) =>
                candidate === entry ? { ...candidate, loaded: false } : candidate,
              )
            : tracked.filter((candidate) => candidate !== entry);
        }
        yield* publish;
      }),
    );
    return snapshot();
  });

  yield* Effect.suspend(() =>
    Effect.forEach(
      new Set(tracked.map((entry) => entry.endpoint)),
      (endpoint) => locked(endpoint)(refresh(endpoint)),
      { concurrency: "unbounded", discard: true },
    ),
  ).pipe(Effect.delay(REFRESH_INTERVAL), Effect.forever, Effect.forkIn(layerScope));

  return OllamaRuntime.of({
    ensure,
    ensureServer,
    turnEnded,
    state: SubscriptionRef.get(stateRef),
    changes: SubscriptionRef.changes(stateRef),
    stop,
  });
});

export const layer = Layer.effect(OllamaRuntime, make());
