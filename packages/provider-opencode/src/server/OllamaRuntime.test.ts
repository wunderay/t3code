import { AgentStartup } from "@t3tools/shared/AgentScope";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import { OpenCodeSettings } from "../settings.ts";
import { readOpenCodeCatalogModel } from "./OpenCodeRuntime.ts";
import {
  localOllamaEndpoint,
  localServerEndpoint,
  make,
  openCodeRunsOnThisHost,
  type LocalServerEnsureInput,
  type OllamaEnsureInput,
} from "./OllamaRuntime.ts";

describe("localOllamaEndpoint", () => {
  it.each([
    {
      providerID: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      expected: "http://127.0.0.1:11434",
    },
    {
      providerID: "ollama",
      baseUrl: "http://LocalHost:8080/v1",
      expected: "http://localhost:8080",
    },
    {
      providerID: "qwen-local",
      baseUrl: "http://[::1]:11434/v1",
      expected: "http://[::1]:11434",
    },
    { providerID: "ollama", baseUrl: "http://gpu-box:11434/v1", expected: null },
    { providerID: "ollama", baseUrl: "https://ollama.example.com/v1", expected: null },
    { providerID: "lmstudio", baseUrl: "http://127.0.0.1:1234/v1", expected: null },
    { providerID: "ollama", baseUrl: undefined, expected: null },
    { providerID: "ollama", baseUrl: "not a url", expected: null },
    { providerID: "ollama", baseUrl: "http://localhost/v1", expected: "http://localhost:11434" },
    { providerID: "ollama", baseUrl: "https://localhost:11434/v1", expected: null },
    {
      providerID: "ollama",
      baseUrl: "http://0.0.0.0:11434/v1",
      expected: "http://127.0.0.1:11434",
    },
  ])("$providerID at $baseUrl is $expected", ({ providerID, baseUrl, expected }) => {
    expect(localOllamaEndpoint({ providerID, baseUrl })).toBe(expected);
  });

  it("treats an OpenCode server on another host as not this host's", () => {
    expect(openCodeRunsOnThisHost("")).toBe(true);
    expect(openCodeRunsOnThisHost("http://127.0.0.1:4096")).toBe(true);
    expect(openCodeRunsOnThisHost("http://workstation.tailnet:4096")).toBe(false);
  });
});

describe("localServerEndpoint", () => {
  it.each([
    {
      providerID: "llamacpp",
      baseUrl: "http://127.0.0.1:47821/v1",
      expected: "http://127.0.0.1:47821",
    },
    {
      providerID: "lmstudio",
      baseUrl: "http://localhost:1234/v1",
      expected: "http://localhost:1234",
    },
    { providerID: "ollama", baseUrl: "http://127.0.0.1:11434/v1", expected: null },
    { providerID: "llamacpp", baseUrl: "http://gpu-box:47821/v1", expected: null },
    { providerID: "llamacpp", baseUrl: undefined, expected: null },
  ])("$providerID at $baseUrl is $expected", ({ providerID, baseUrl, expected }) => {
    expect(localServerEndpoint({ providerID, baseUrl })).toBe(expected);
  });
});

const decodeSettings = Schema.decodeUnknownOption(OpenCodeSettings);

describe("OpenCodeSettings", () => {
  it("starts no local model server and unloads after 10 minutes unless set", () => {
    expect(
      decodeSettings({}).pipe((option) => option._tag === "Some" && option.value),
    ).toMatchObject({ localServerCommand: "", localModelIdleMinutes: "10" });
  });

  it.each([
    { minutes: " 0 ", accepted: true },
    { minutes: "", accepted: true },
    { minutes: "soon", accepted: false },
    { minutes: "1.5", accepted: false },
  ])("takes '$minutes' for the idle minutes: $accepted", ({ minutes, accepted }) => {
    expect(decodeSettings({ localModelIdleMinutes: minutes })._tag).toBe(
      accepted ? "Some" : "None",
    );
  });
});

describe("readOpenCodeCatalogModel", () => {
  it.effect("names the server on this host behind an OpenCode provider that is not Ollama", () =>
    Effect.gen(function* () {
      const client = {
        provider: {
          list: async () => ({
            data: {
              all: [
                {
                  id: "llamacpp",
                  options: { baseURL: "http://127.0.0.1:47821/v1" },
                  models: { Qwen4: { api: { id: "Qwen4", url: "" }, variants: {} } },
                },
              ],
            },
          }),
        },
      };

      const entry = yield* readOpenCodeCatalogModel(client as never, {
        providerID: "llamacpp",
        modelID: "Qwen4",
      });

      expect(entry?.localOllama).toBeUndefined();
      expect(entry?.localServer).toEqual({
        endpoint: "http://127.0.0.1:47821",
        runtimeModel: "Qwen4",
        runtime: "llamacpp",
      });
    }),
  );

  it.effect(
    "names the Ollama endpoint and model behind an OpenCode provider configured for it",
    () =>
      Effect.gen(function* () {
        const client = {
          provider: {
            list: async () => ({
              data: {
                all: [
                  {
                    id: "ollama",
                    options: { baseURL: "http://127.0.0.1:11434/v1" },
                    models: { "qwen3:8b": { api: { id: "qwen3:8b", url: "" }, variants: {} } },
                  },
                ],
              },
            }),
          },
        };

        const entry = yield* readOpenCodeCatalogModel(client as never, {
          providerID: "ollama",
          modelID: "qwen3:8b",
        });

        expect(entry?.localOllama).toEqual({
          endpoint: "http://127.0.0.1:11434",
          runtimeModel: "qwen3:8b",
        });
      }),
  );
});

const ENDPOINT = "http://127.0.0.1:11434";
const ENSURE: OllamaEnsureInput = {
  instanceId: ProviderInstanceId.make("opencode"),
  model: "ollama/qwen3:8b",
  runtimeModel: "qwen3:8b",
  endpoint: ENDPOINT,
  binaryPath: "ollama",
  environment: { PATH: "/usr/bin" },
};

interface FakeOllama {
  up: boolean;
  /** Models /api/ps reports, whichever client loaded them. */
  running: Array<string>;
  readonly requests: Array<{ readonly path: string; readonly body: unknown }>;
  readonly generate: (body: Record<string, unknown>) => Response | Effect.Effect<Response>;
}

const fakeHttp = (ollama: FakeOllama) =>
  HttpClient.make((request) =>
    Effect.suspend(() => {
      const path = new URL(request.url).pathname;
      // A refused connection, as the runtime sees it: no Ollama answer.
      if (!ollama.up) return Effect.succeed(new Response(null, { status: 503 }));
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : undefined;
      ollama.requests.push({ path, body });
      const response =
        path === "/api/version"
          ? Response.json({ version: "0.12.0" })
          : path === "/api/generate"
            ? ollama.generate(body)
            : Response.json({ models: ollama.running.map((name) => ({ name })) });
      return Effect.isEffect(response) ? response : Effect.succeed(response);
    }).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response))),
  );

interface FakeChild {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: unknown;
  readonly killed: Deferred.Deferred<void>;
}

const fakeSpawner = (
  server: { up: boolean },
  spawned: Array<FakeChild>,
  outcome: "serves" | "missing" | "silent" | "exits" = "serves",
  started?: Deferred.Deferred<void>,
) =>
  ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") return yield* Effect.die("unexpected pipeline");
      if (outcome === "missing") {
        return yield* PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          description: "spawn ollama ENOENT",
        });
      }
      const killed = yield* Deferred.make<void>();
      spawned.push({
        command: command.command,
        args: command.args.map(String),
        env: command.options.env,
        killed,
      });
      server.up = outcome === "serves";
      if (started !== undefined) yield* Deferred.succeed(started, undefined);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(4242),
        exitCode:
          outcome === "exits"
            ? Effect.succeed(ChildProcessSpawner.ExitCode(1))
            : Deferred.await(killed).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () =>
          Effect.sync(() => {
            server.up = false;
          }).pipe(Effect.andThen(Deferred.succeed(killed, undefined)), Effect.asVoid),
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );

const setup = (input: {
  readonly up: boolean;
  readonly missing?: boolean;
  readonly generate?: (body: Record<string, unknown>) => Response | Effect.Effect<Response>;
}) =>
  Effect.gen(function* () {
    const ollama: FakeOllama = {
      up: input.up,
      running: [],
      requests: [],
      generate: input.generate ?? (() => Response.json({ done: true })),
    };
    const spawned: Array<FakeChild> = [];
    const runtime = yield* make().pipe(
      Effect.provideService(HttpClient.HttpClient, fakeHttp(ollama)),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        fakeSpawner(ollama, spawned, input.missing ? "missing" : "serves"),
      ),
    );
    return { runtime, ollama, spawned };
  });

const recordStartup = (phases: Array<string | undefined>) =>
  Effect.provideService(AgentStartup, (phase) =>
    Effect.sync(() => {
      phases.push(phase);
    }),
  );

describe("OllamaRuntime", () => {
  it.effect("loads the model on an Ollama that is already running, without starting one", () =>
    Effect.gen(function* () {
      const { runtime, ollama, spawned } = yield* setup({ up: true });

      const phases: Array<string | undefined> = [];
      yield* runtime.ensure(ENSURE).pipe(recordStartup(phases));
      expect(phases).toEqual(["model-load", undefined]);

      expect(spawned).toEqual([]);
      expect(ollama.requests.filter((request) => request.path === "/api/generate")).toEqual([
        { path: "/api/generate", body: { model: "qwen3:8b" } },
      ]);
      expect((yield* runtime.state).models).toEqual([
        {
          instanceId: ENSURE.instanceId,
          model: "ollama/qwen3:8b",
          runtimeModel: "qwen3:8b",
          loaded: true,
          serverStartedByT3: false,
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts Ollama on the endpoint's address when it is down, then loads the model", () =>
    Effect.gen(function* () {
      const { runtime, ollama, spawned } = yield* setup({ up: false });

      const phases: Array<string | undefined> = [];
      yield* runtime.ensure(ENSURE).pipe(recordStartup(phases));
      expect(phases).toEqual(["model-server", "model-load", undefined]);

      expect(spawned.map(({ command, args, env }) => ({ command, args, env }))).toEqual([
        {
          command: "ollama",
          args: ["serve"],
          env: { PATH: "/usr/bin", OLLAMA_HOST: "127.0.0.1:11434" },
        },
      ]);
      expect(ollama.requests.map((request) => request.path)).toEqual([
        "/api/version",
        "/api/generate",
      ]);
      expect((yield* runtime.state).models[0]?.serverStartedByT3).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("says Ollama is not installed when its binary cannot be found", () =>
    Effect.gen(function* () {
      const { runtime } = yield* setup({ up: false, missing: true });

      const phases: Array<string | undefined> = [];
      const error = yield* runtime.ensure(ENSURE).pipe(recordStartup(phases), Effect.flip);
      expect(phases).toEqual(["model-server", undefined]);

      expect(error.message).toMatch(/^Ollama is not installed, so qwen3:8b cannot start\./);
      expect((yield* runtime.state).models).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("passes on Ollama's reason when the model cannot load", () =>
    Effect.gen(function* () {
      const { runtime } = yield* setup({
        up: true,
        generate: () =>
          Response.json(
            { error: 'model "qwen3:8b" not found, try pulling it first' },
            { status: 404 },
          ),
      });

      const error = yield* runtime.ensure(ENSURE).pipe(Effect.flip);

      expect(error.message).toBe(
        'Ollama could not load qwen3:8b: model "qwen3:8b" not found, try pulling it first',
      );
    }).pipe(Effect.scoped),
  );

  it.effect("starts Ollama on the configured IPv6 listener", () =>
    Effect.gen(function* () {
      const { runtime, spawned } = yield* setup({ up: false });

      yield* runtime.ensure({ ...ENSURE, endpoint: "http://[::1]:11434" });

      expect(spawned[0]?.env).toEqual({ PATH: "/usr/bin", OLLAMA_HOST: "[::1]:11434" });
    }).pipe(Effect.scoped),
  );

  it.effect("Stop only unloads the model; the Ollama it started keeps running", () =>
    Effect.gen(function* () {
      const { runtime, ollama, spawned } = yield* setup({ up: false });
      yield* runtime.ensure(ENSURE);

      const state = yield* runtime.stop({ instanceId: ENSURE.instanceId, model: ENSURE.model });

      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(false);
      expect(ollama.up).toBe(true);
      expect(ollama.requests.at(-1)).toEqual({
        path: "/api/generate",
        body: { model: "qwen3:8b", keep_alive: 0 },
      });
      // Still listed, so the user can stop the server explicitly.
      expect(state.models).toEqual([
        {
          instanceId: ENSURE.instanceId,
          model: "ollama/qwen3:8b",
          runtimeModel: "qwen3:8b",
          loaded: false,
          serverStartedByT3: true,
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops the Ollama it started only when asked, signalling only that child", () =>
    Effect.gen(function* () {
      const { runtime, ollama, spawned } = yield* setup({ up: false });
      yield* runtime.ensure(ENSURE);
      yield* runtime.ensure({ ...ENSURE, model: "ollama/llama3.2", runtimeModel: "llama3.2" });

      const state = yield* runtime.stop({
        instanceId: ENSURE.instanceId,
        model: ENSURE.model,
        stopServer: true,
      });

      expect(state.models).toEqual([]);
      expect(spawned).toHaveLength(1);
      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(true);
      expect(
        ollama.requests.filter((request) => request.path === "/api/generate").slice(-2),
      ).toEqual([
        { path: "/api/generate", body: { model: "qwen3:8b", keep_alive: 0 } },
        { path: "/api/generate", body: { model: "llama3.2", keep_alive: 0 } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("never stops an Ollama it did not start, even when asked", () =>
    Effect.gen(function* () {
      const { runtime, ollama } = yield* setup({ up: true });
      yield* runtime.ensure(ENSURE);

      const state = yield* runtime.stop({
        instanceId: ENSURE.instanceId,
        model: ENSURE.model,
        stopServer: true,
      });

      expect(state.models).toEqual([]);
      expect(ollama.up).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("only unloads the model from an Ollama it did not start", () =>
    Effect.gen(function* () {
      const { runtime, ollama } = yield* setup({ up: true });
      yield* runtime.ensure(ENSURE);

      const state = yield* runtime.stop({ instanceId: ENSURE.instanceId, model: ENSURE.model });

      expect(state.models).toEqual([]);
      expect(ollama.up).toBe(true);
      expect(ollama.requests.filter((request) => request.path === "/api/generate").at(-1)).toEqual({
        path: "/api/generate",
        body: { model: "qwen3:8b", keep_alive: 0 },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("stops the Ollama it started when T3 Code's server shuts down", () =>
    Effect.gen(function* () {
      const spawned = yield* Effect.scoped(
        Effect.gen(function* () {
          const { runtime, spawned } = yield* setup({ up: false });
          yield* runtime.ensure(ENSURE);
          return spawned;
        }),
      );

      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(true);
    }),
  );
});

const SERVER = "http://127.0.0.1:47821";
const COMMAND = String.raw`"C:\Program Files\llama-swap\llama-swap.exe" -config C:\Users\x\llama-swap\config.yaml -listen 127.0.0.1:47821`;
const ENSURE_SERVER: LocalServerEnsureInput = {
  instanceId: ProviderInstanceId.make("opencode"),
  model: "llamacpp/Qwen4",
  runtimeModel: "Qwen4",
  runtime: "llamacpp",
  endpoint: SERVER,
  command: COMMAND,
  idleMinutes: 10,
  turn: "attempt-1",
  environment: { PATH: "/usr/bin" },
};
const QWEN4 = {
  instanceId: ENSURE_SERVER.instanceId,
  model: "llamacpp/Qwen4",
  runtimeModel: "Qwen4",
  runtime: "llamacpp",
};
const UNLOAD = "POST /api/models/unload";

interface FakeServer {
  up: boolean;
  /** The models llama-swap lists as loaded; null for a server that is not llama-swap. */
  running: Array<string> | null;
  readonly requests: Array<string>;
}

const fakeServerHttp = (server: FakeServer) =>
  HttpClient.make((request) =>
    Effect.suspend(() => {
      if (!server.up) {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        );
      }
      const path = new URL(request.url).pathname;
      server.requests.push(`${request.method} ${path}`);
      if (server.running === null) return Effect.succeed(new Response(null, { status: 404 }));
      if (path !== "/running") server.running = [];
      return Effect.succeed(
        Response.json({
          running: server.running.map((model) => ({ model, state: "ready", ttl: 900 })),
        }),
      );
    }).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response))),
  );

const setupServer = (input: {
  readonly up: boolean;
  readonly running?: Array<string> | null;
  readonly outcome?: "serves" | "missing" | "silent" | "exits";
}) =>
  Effect.gen(function* () {
    const server: FakeServer = {
      up: input.up,
      running: input.running === undefined ? [] : input.running,
      requests: [],
    };
    const spawned: Array<FakeChild> = [];
    const started = yield* Deferred.make<void>();
    const runtime = yield* make().pipe(
      Effect.provideService(HttpClient.HttpClient, fakeServerHttp(server)),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        fakeSpawner(server, spawned, input.outcome, started),
      ),
    );
    return { runtime, server, spawned, started };
  });

describe("OllamaRuntime local model server", () => {
  it.effect("starts the configured command when the endpoint does not answer", () =>
    Effect.gen(function* () {
      const { runtime, spawned } = yield* setupServer({ up: false });

      const phases: Array<string | undefined> = [];
      yield* runtime.ensureServer(ENSURE_SERVER).pipe(recordStartup(phases));
      expect(phases).toEqual(["model-server", "model-wait"]);

      expect(spawned.map(({ command, args, env }) => ({ command, args, env }))).toEqual([
        {
          command: String.raw`C:\Program Files\llama-swap\llama-swap.exe`,
          args: [
            "-config",
            String.raw`C:\Users\x\llama-swap\config.yaml`,
            "-listen",
            "127.0.0.1:47821",
          ],
          env: { PATH: "/usr/bin" },
        },
      ]);
      // The server loads the model itself, on the turn's first request.
      expect((yield* runtime.state).models).toEqual([
        { ...QWEN4, loaded: false, serverStartedByT3: true },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts nothing for an endpoint that answers", () =>
    Effect.gen(function* () {
      const { runtime, spawned } = yield* setupServer({ up: true, running: ["Qwen4"] });

      const phases: Array<string | undefined> = [];
      yield* runtime.ensureServer(ENSURE_SERVER).pipe(recordStartup(phases));
      expect(phases).toEqual([]);

      expect(spawned).toEqual([]);
      expect((yield* runtime.state).models).toEqual([
        { ...QWEN4, loaded: true, serverStartedByT3: false },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts nothing without a command, and lists nothing for a dead endpoint", () =>
    Effect.gen(function* () {
      const { runtime, spawned } = yield* setupServer({ up: false });

      yield* runtime.ensureServer({ ...ENSURE_SERVER, command: "" });

      expect(spawned).toEqual([]);
      expect((yield* runtime.state).models).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("names the command and the address when the server never answers", () =>
    Effect.gen(function* () {
      const { runtime, spawned, started } = yield* setupServer({ up: false, outcome: "silent" });

      const refused = yield* runtime
        .ensureServer(ENSURE_SERVER)
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Deferred.await(started);
      yield* TestClock.adjust("30 seconds");

      expect((yield* Fiber.join(refused)).message).toBe(
        `The local model server at ${SERVER} (command: ${COMMAND}) did not answer within 30 seconds`,
      );
      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(true);
      expect((yield* runtime.state).models).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("stops the command when the turn is interrupted before the server answers", () =>
    Effect.gen(function* () {
      const { runtime, spawned, started } = yield* setupServer({ up: false, outcome: "silent" });

      const starting = yield* runtime.ensureServer(ENSURE_SERVER).pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      yield* TestClock.adjust(0);
      yield* Fiber.interrupt(starting);

      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("splits the command the way Windows writes paths", () =>
    Effect.gen(function* () {
      const { runtime, spawned } = yield* setupServer({ up: false });

      yield* runtime.ensureServer({
        ...ENSURE_SERVER,
        command: String.raw`C:\Users\O'Brien\llama-swap.exe -config "\\nas\share\my config.yaml" -models "C:\my models\" -v`,
      });

      expect([spawned[0]?.command, ...(spawned[0]?.args ?? [])]).toEqual([
        String.raw`C:\Users\O'Brien\llama-swap.exe`,
        "-config",
        String.raw`\\nas\share\my config.yaml`,
        "-models",
        "C:\\my models\\",
        "-v",
      ]);
    }).pipe(Effect.provideService(HostProcess.Platform, "win32"), Effect.scoped),
  );

  it.effect("does not hold up an Ollama turn while another server is still starting", () =>
    Effect.gen(function* () {
      const ollama: FakeOllama = {
        up: true,
        running: [],
        requests: [],
        generate: () => Response.json({ done: true }),
      };
      const server: FakeServer = { up: false, running: [], requests: [] };
      const started = yield* Deferred.make<void>();
      const runtime = yield* make().pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            (request.url.startsWith(SERVER) ? fakeServerHttp(server) : fakeHttp(ollama)).execute(
              request,
            ),
          ),
        ),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          fakeSpawner(server, [], "silent", started),
        ),
      );
      yield* runtime.ensureServer(ENSURE_SERVER).pipe(Effect.ignore, Effect.forkScoped);
      yield* Deferred.await(started);

      yield* runtime.ensure(ENSURE).pipe(Effect.forkScoped);
      yield* TestClock.adjust("1 second");

      expect((yield* runtime.state).models.map((model) => model.model)).toEqual([ENSURE.model]);
    }).pipe(Effect.scoped),
  );

  it.effect("names the command and the address when the command exits early", () =>
    Effect.gen(function* () {
      const { runtime } = yield* setupServer({ up: false, outcome: "exits" });

      const refused = yield* runtime.ensureServer(ENSURE_SERVER).pipe(Effect.flip);

      expect(refused.message).toBe(
        `The local model server at ${SERVER} (command: ${COMMAND}) exited before it was ready (exit code 1)`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("says so when the command's program does not exist", () =>
    Effect.gen(function* () {
      const { runtime } = yield* setupServer({ up: false, outcome: "missing" });

      const refused = yield* runtime.ensureServer(ENSURE_SERVER).pipe(Effect.flip);

      expect(refused.message).toBe(
        `The local model server at ${SERVER} (command: ${COMMAND}) could not start: its program was not found.`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("follows a model the turn is still loading on a server it did not start", () =>
    Effect.gen(function* () {
      const { runtime, server } = yield* setupServer({ up: true });
      yield* runtime.ensureServer(ENSURE_SERVER);

      yield* TestClock.adjust("15 seconds");
      expect((yield* runtime.state).models).toEqual([
        { ...QWEN4, loaded: false, serverStartedByT3: false },
      ]);

      server.running = ["Qwen4"];
      yield* TestClock.adjust("15 seconds");
      expect((yield* runtime.state).models).toEqual([
        { ...QWEN4, loaded: true, serverStartedByT3: false },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("unloads the models once idle, leaving the server it started running", () =>
    Effect.gen(function* () {
      const { runtime, server, spawned } = yield* setupServer({ up: false });
      yield* runtime.ensureServer(ENSURE_SERVER);
      server.running = ["Qwen4"];

      yield* runtime.turnEnded("attempt-1");
      yield* TestClock.adjust("9 minutes");
      expect(server.requests).not.toContain(UNLOAD);
      expect((yield* runtime.state).models[0]?.loaded).toBe(true);

      yield* TestClock.adjust("1 minute");
      expect(server.requests.filter((request) => request === UNLOAD)).toHaveLength(1);
      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(false);
      expect((yield* runtime.state).models).toEqual([
        { ...QWEN4, loaded: false, serverStartedByT3: true },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for the last turn to end, and a new turn ends the wait", () =>
    Effect.gen(function* () {
      const { runtime, server } = yield* setupServer({ up: true, running: ["Qwen4"] });
      yield* runtime.ensureServer(ENSURE_SERVER);
      yield* runtime.ensureServer({ ...ENSURE_SERVER, turn: "attempt-2" });

      yield* runtime.turnEnded("attempt-1");
      yield* TestClock.adjust("10 minutes");
      expect(server.requests).not.toContain(UNLOAD);

      yield* runtime.turnEnded("attempt-2");
      yield* TestClock.adjust("9 minutes");
      yield* runtime.ensureServer({ ...ENSURE_SERVER, turn: "attempt-3" });
      yield* TestClock.adjust("10 minutes");
      expect(server.requests).not.toContain(UNLOAD);

      yield* runtime.turnEnded("attempt-3");
      yield* TestClock.adjust("10 minutes");
      expect(server.requests.filter((request) => request === UNLOAD)).toHaveLength(1);
      expect((yield* runtime.state).models).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([0, Number.NaN])("never unloads with %s idle minutes", (idleMinutes) =>
    Effect.gen(function* () {
      const { runtime, server } = yield* setupServer({ up: true, running: ["Qwen4"] });
      yield* runtime.ensureServer({ ...ENSURE_SERVER, idleMinutes });

      yield* runtime.turnEnded("attempt-1");
      yield* TestClock.adjust("1 day");

      expect(server.requests).not.toContain(UNLOAD);
    }).pipe(Effect.scoped),
  );

  it.effect("stops the server it started when that server cannot unload", () =>
    Effect.gen(function* () {
      const { runtime, server, spawned } = yield* setupServer({ up: false, running: null });
      yield* runtime.ensureServer(ENSURE_SERVER);

      yield* runtime.turnEnded("attempt-1");
      yield* TestClock.adjust("10 minutes");

      expect(server.requests).toContain(UNLOAD);
      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(true);
      expect((yield* runtime.state).models).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("Stop unloads the models, and removes a server it did not start from the list", () =>
    Effect.gen(function* () {
      const { runtime, server } = yield* setupServer({ up: true, running: ["Qwen4"] });
      yield* runtime.ensureServer(ENSURE_SERVER);
      yield* runtime.turnEnded("attempt-1");

      const state = yield* runtime.stop({ instanceId: QWEN4.instanceId, model: QWEN4.model });

      expect(server.requests.at(-2)).toBe(UNLOAD);
      expect(server.up).toBe(true);
      expect(state.models).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([{ startedByT3: false }, { startedByT3: true }])(
    "Stop reports a server that cannot unload and leaves it running (started by T3 Code: $startedByT3)",
    ({ startedByT3 }) =>
      Effect.gen(function* () {
        const { runtime, server } = yield* setupServer({ up: !startedByT3 });
        yield* runtime.ensureServer(ENSURE_SERVER);
        server.running = null;

        const error = yield* runtime
          .stop({ instanceId: QWEN4.instanceId, model: QWEN4.model })
          .pipe(Effect.flip);

        expect(error.message).toBe(
          "Qwen4 could not be unloaded: its server did not answer the request",
        );
        expect(server.up).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect("stops the server it started only when asked, without unloading first", () =>
    Effect.gen(function* () {
      const { runtime, server, spawned } = yield* setupServer({ up: false });
      yield* runtime.ensureServer(ENSURE_SERVER);
      yield* runtime.turnEnded("attempt-1");

      const state = yield* runtime.stop({
        instanceId: QWEN4.instanceId,
        model: QWEN4.model,
        stopServer: true,
      });

      expect(yield* Deferred.isDone(spawned[0]!.killed)).toBe(true);
      expect(server.requests).not.toContain(UNLOAD);
      expect(state.models).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
