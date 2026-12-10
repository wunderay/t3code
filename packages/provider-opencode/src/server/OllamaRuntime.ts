import {
  type LocalModel,
  type LocalModelsState,
  type LocalModelStopInput,
  type ProviderInstanceId,
  ProviderSetupError,
} from "@t3tools/contracts";
import { isCommandMissingCause } from "@t3tools/provider-core/server/snapshotProbe";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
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

export class OllamaRuntime extends Context.Service<
  OllamaRuntime,
  {
    /** Starts Ollama if it is down, then loads the model, before a turn uses it. */
    readonly ensure: (input: OllamaEnsureInput) => Effect.Effect<void, ProviderSetupError>;
    readonly state: Effect.Effect<LocalModelsState>;
    readonly changes: Stream.Stream<LocalModelsState>;
    /**
     * Unloads the model. With `stopServer`, also stops the Ollama T3 Code started for it,
     * which ends any other client's use of that server; never an Ollama it did not start.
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
}

interface OwnedServer {
  readonly scope: Scope.Closeable;
}

const OllamaError = Schema.Struct({ error: Schema.String });
const decodeOllamaError = Schema.decodeUnknownOption(Schema.fromJsonString(OllamaError));
const OllamaRunning = Schema.Struct({
  models: Schema.Array(Schema.Struct({ name: Schema.String })),
});
const decodeOllamaRunning = Schema.decodeUnknownOption(Schema.fromJsonString(OllamaRunning));

const sameModel = (left: string, right: string) =>
  left === right || `${left}:latest` === right || left === `${right}:latest`;

export const make = Effect.fn("OllamaRuntime.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const layerScope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);
  let tracked: ReadonlyArray<TrackedModel> = [];
  const servers = new Map<string, OwnedServer>();
  const stateRef = yield* SubscriptionRef.make<LocalModelsState>({ models: [] });

  const snapshot = (): LocalModelsState => ({
    models: tracked.map((entry): LocalModel => ({
      instanceId: entry.instanceId,
      model: entry.model,
      runtimeModel: entry.runtimeModel,
      loaded: entry.loaded,
      serverStartedByT3: servers.has(entry.endpoint),
    })),
  });
  const publish = Effect.suspend(() => {
    const next = snapshot();
    return SubscriptionRef.get(stateRef).pipe(
      Effect.flatMap((current) =>
        JSON.stringify(current) === JSON.stringify(next)
          ? Effect.void
          : SubscriptionRef.set(stateRef, next),
      ),
    );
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

  const startServer = Effect.fn("OllamaRuntime.startServer")(function* (input: OllamaEnsureInput) {
    const url = new URL(input.endpoint);
    const scope = yield* Scope.fork(layerScope);
    const environment = { ...input.environment, OLLAMA_HOST: url.host };
    const started = Effect.gen(function* () {
      const command = yield* resolveSpawnCommand(input.binaryPath, ["serve"], {
        env: environment,
        extendEnv: input.environment === undefined,
      });
      const child = yield* spawner
        .spawn(
          ChildProcess.make(command.command, command.args, {
            shell: command.shell,
            env: environment,
            extendEnv: input.environment === undefined,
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
            `Ollama exited before it was ready (exit code ${Number(code)})${
              stderr.trim() ? `: ${stderr.trim().split("\n").at(-1)}` : ""
            }`,
          ),
        ),
      );
      const ready = responding(input.endpoint).pipe(
        Effect.filterOrFail(
          (up) => up,
          () => "not ready",
        ),
        Effect.retry(Schedule.spaced("250 millis")),
        Effect.timeoutOrElse({
          duration: START_TIMEOUT,
          orElse: () => Effect.fail(`Ollama did not answer within ${START_TIMEOUT}`),
        }),
      );
      yield* Effect.raceFirst(ready, exited);
      servers.set(input.endpoint, { scope });
      // A server that exits on its own leaves nothing to stop.
      yield* child.exitCode.pipe(
        Effect.andThen(
          lock.withPermits(1)(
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
            ? `Ollama is not installed, so ${input.runtimeModel} cannot start. Install it from ollama.com, or set Ollama's binary path in OpenCode's settings.`
            : `Ollama could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
      Effect.tapError(() => Scope.close(scope, Exit.void)),
      Effect.mapError((detail) => setupError(input.instanceId, "start-local-model", detail)),
    );
  });

  const ensure = Effect.fn("OllamaRuntime.ensure")(function* (input: OllamaEnsureInput) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* responding(input.endpoint))) {
          // A server T3 started that stopped answering is replaced.
          yield* closeServer(input.endpoint);
          yield* startServer(input);
        }
      }),
    );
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
        lock.withPermits(1)(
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
  });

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
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const entry = tracked.find(
          (candidate) =>
            candidate.instanceId === input.instanceId && candidate.model === input.model,
        );
        if (entry === undefined) return;
        const owned = servers.has(entry.endpoint);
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

  // Ollama unloads an idle model on its own (keep_alive); the state follows it.
  const refresh = lock.withPermits(1)(
    Effect.gen(function* () {
      const endpoints = [...new Set(tracked.map((entry) => entry.endpoint))];
      const running = new Map<string, ReadonlyArray<string> | null>();
      for (const endpoint of endpoints) running.set(endpoint, yield* readRunning(endpoint));
      tracked = tracked.flatMap((entry) => {
        const names = running.get(entry.endpoint) ?? null;
        const loaded = names?.some((name) => sameModel(entry.runtimeModel, name)) ?? false;
        return loaded || servers.has(entry.endpoint) ? [{ ...entry, loaded }] : [];
      });
      yield* publish;
    }),
  );
  yield* refresh.pipe(Effect.delay(REFRESH_INTERVAL), Effect.forever, Effect.forkIn(layerScope));

  return OllamaRuntime.of({
    ensure,
    state: SubscriptionRef.get(stateRef),
    changes: SubscriptionRef.changes(stateRef),
    stop,
  });
});

export const layer = Layer.effect(OllamaRuntime, make());
