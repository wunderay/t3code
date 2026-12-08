import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { readOpenCodeCatalogModel } from "./OpenCodeRuntime.ts";
import {
  localOllamaEndpoint,
  make,
  openCodeRunsOnThisHost,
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

describe("readOpenCodeCatalogModel", () => {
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

const fakeSpawner = (ollama: FakeOllama, spawned: Array<FakeChild>, missing = false) =>
  ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") return yield* Effect.die("unexpected pipeline");
      if (missing) {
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
      ollama.up = true;
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(4242),
        exitCode: Deferred.await(killed).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () =>
          Effect.sync(() => {
            ollama.up = false;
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
        fakeSpawner(ollama, spawned, input.missing),
      ),
    );
    return { runtime, ollama, spawned };
  });

describe("OllamaRuntime", () => {
  it.effect("loads the model on an Ollama that is already running, without starting one", () =>
    Effect.gen(function* () {
      const { runtime, ollama, spawned } = yield* setup({ up: true });

      yield* runtime.ensure(ENSURE);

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

      yield* runtime.ensure(ENSURE);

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

      const error = yield* runtime.ensure(ENSURE).pipe(Effect.flip);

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
