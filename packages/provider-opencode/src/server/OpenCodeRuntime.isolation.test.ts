import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AgentIsolation,
  AgentIsolationError,
  type AgentIsolationShape,
} from "@t3tools/shared/AgentIsolation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";

const THIS_MACHINE = "this-machine.t3code.internal";

const provider = (id: string, baseURL: string) =>
  JSON.stringify({ provider: { [id]: { options: { baseURL } } } });

describe("openCodeEndpoints", () => {
  it("reads a provider's endpoint from JSON with comments and trailing commas", () => {
    const text = [
      "{",
      "  // a local model",
      '  "provider": {',
      '    "llama": { "options": { "baseURL": "http://127.0.0.1:8080/v1", }, }, /* served',
      "    by llama.cpp */",
      "  },",
      "}",
    ].join("\n");

    const endpoint = {
      provider: "llama",
      baseURL: "http://127.0.0.1:8080/v1",
      host: "127.0.0.1:8080",
      local: true,
    };
    expect(OpenCodeRuntime.openCodeEndpoints([text])).toEqual([endpoint]);
    // As PowerShell writes a file: with a byte-order mark.
    expect(OpenCodeRuntime.openCodeEndpoints([`\uFEFF${text}`])).toEqual([endpoint]);
  });

  it("writes out the port a URL leaves to its scheme", () => {
    const endpoints = OpenCodeRuntime.openCodeEndpoints([
      provider("hosted", "https://models.example.com/api?key=a"),
      provider("plain", "http://models.example.com/v1"),
      provider("local", "http://localhost/v1"),
    ]);

    expect(Object.fromEntries(endpoints.map((endpoint) => [endpoint.provider, endpoint]))).toEqual({
      hosted: {
        provider: "hosted",
        baseURL: "https://models.example.com:443/api?key=a",
        host: "models.example.com:443",
        local: false,
      },
      plain: {
        provider: "plain",
        baseURL: "http://models.example.com:80/v1",
        host: "models.example.com:80",
        local: false,
      },
      local: {
        provider: "local",
        baseURL: "http://localhost:80/v1",
        host: "localhost:80",
        local: true,
      },
    });
  });

  it("takes a provider's endpoint from the later text", () => {
    const endpoints = OpenCodeRuntime.openCodeEndpoints([
      provider("llama", "http://127.0.0.1:8080/v1"),
      provider("llama", "http://127.0.0.1:9090/v1"),
    ]);

    expect(endpoints.map((endpoint) => endpoint.host)).toEqual(["127.0.0.1:9090"]);
  });

  it("skips a text that is not configuration and an endpoint that is not HTTP", () => {
    const endpoints = OpenCodeRuntime.openCodeEndpoints([
      "not configuration",
      provider("socket", "unix:///run/model.sock"),
      provider("llama", "http://127.0.0.1:8080/v1"),
    ]);

    expect(endpoints.map((endpoint) => endpoint.provider)).toEqual(["llama"]);
  });
});

describe("withLocalEndpoints", () => {
  const endpoints = OpenCodeRuntime.openCodeEndpoints([
    provider("llama", "http://localhost/v1"),
    provider("hosted", "https://models.example.com/v1"),
  ]);

  it("adds only the local endpoints, with their ports, and keeps the rest of the content", () => {
    const content = [
      "{",
      '  "model": "llama/qwen", // the default',
      '  "instructions": ["// not a comment", "a, ]"],',
      '  "provider": {',
      '    "llama": { "name": "Llama", "options": { "apiKey": "key", "baseURL": "http://localhost/v1" } },',
      '    "other": { "name": "Other" },',
      "  },",
      "}",
    ].join("\n");

    expect(JSON.parse(OpenCodeRuntime.withLocalEndpoints(content, endpoints))).toEqual({
      model: "llama/qwen",
      instructions: ["// not a comment", "a, ]"],
      provider: {
        llama: { name: "Llama", options: { apiKey: "key", baseURL: "http://localhost:80/v1" } },
        other: { name: "Other" },
      },
    });
  });

  it("states a local endpoint the content does not name", () => {
    expect(JSON.parse(OpenCodeRuntime.withLocalEndpoints("{}", endpoints))).toEqual({
      provider: { llama: { options: { baseURL: "http://localhost:80/v1" } } },
    });
  });

  it("returns content it cannot read, or that no local endpoint adds to, as it is", () => {
    const commented = '{ "model": "hosted/x", } // kept';

    expect(OpenCodeRuntime.withLocalEndpoints("not configuration", endpoints)).toBe(
      "not configuration",
    );
    expect(
      OpenCodeRuntime.withLocalEndpoints(
        commented,
        endpoints.filter((endpoint) => !endpoint.local),
      ),
    ).toBe(commented);
  });
});

describe("reachedFromSandbox", () => {
  it("names this machine in a loopback URL, keeping its port, path and query", () => {
    expect(
      OpenCodeRuntime.reachedFromSandbox("http://127.0.0.1:3773/mcp/thread?token=a", THIS_MACHINE),
    ).toBe(`http://${THIS_MACHINE}:3773/mcp/thread?token=a`);
  });

  it("leaves a URL of another host, and any URL outside a sandbox, as it is", () => {
    expect(OpenCodeRuntime.reachedFromSandbox("https://mcp.example.com/mcp", THIS_MACHINE)).toBe(
      "https://mcp.example.com/mcp",
    );
    expect(OpenCodeRuntime.reachedFromSandbox("http://127.0.0.1:3773/mcp", undefined)).toBe(
      "http://127.0.0.1:3773/mcp",
    );
  });
});

describe("readOpenCodeUserConfigs", () => {
  const folders = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = (yield* fs.makeTempDirectoryScoped({ prefix: "t3-opencode-configs-" })).replaceAll(
      "\\",
      "/",
    );
    const write = (file: string, text: string) =>
      fs
        .makeDirectory(file.slice(0, file.lastIndexOf("/")), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(file, text)));
    return { root, write };
  });

  it.effect(
    "reads the config folder, the OPENCODE_CONFIG file and OPENCODE_CONFIG_DIR, in the order OpenCode applies them",
    () =>
      Effect.gen(function* () {
        const { root, write } = yield* folders;
        const text = (port: number) => provider("llama", `http://127.0.0.1:${port}/v1`);
        yield* write(`${root}/dir/opencode.json`, text(3));
        yield* write(`${root}/dir/opencode.jsonc`, text(4));
        yield* write(`${root}/dir/config.json`, text(5));
        yield* write(`${root}/named.json`, text(2));
        yield* write(`${root}/xdg/opencode/opencode.json`, text(1));
        yield* write(`${root}/project/opencode.json`, text(6));

        const texts = yield* OpenCodeRuntime.readOpenCodeUserConfigs({
          OPENCODE_CONFIG_DIR: `${root}/dir`,
          OPENCODE_CONFIG: `${root}/named.json`,
          XDG_CONFIG_HOME: `${root}/xdg`,
        }).pipe(Effect.provideService(HostProcess.WorkingDirectory, `${root}/project`));

        expect(texts).toEqual([1, 2, 3, 4, 5].map(text));
        expect(OpenCodeRuntime.openCodeEndpoints(texts).map((endpoint) => endpoint.host)).toEqual([
          "127.0.0.1:5",
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads no configuration that lies in the thread's own folders", () =>
    Effect.gen(function* () {
      const { root, write } = yield* folders;
      yield* write(`${root}/xdg/opencode/opencode.json`, "owner");
      yield* write(`${root}/project/planted.json`, "thread");
      yield* write(`${root}/project/config/opencode.json`, "thread");

      const texts = yield* OpenCodeRuntime.readOpenCodeUserConfigs(
        {
          XDG_CONFIG_HOME: `${root}/xdg`,
          OPENCODE_CONFIG: `${root}/project/planted.json`,
          OPENCODE_CONFIG_DIR: `${root}/project/config`,
        },
        [`${root}/project`],
      );

      expect(texts).toEqual(["owner"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("falls back to XDG_CONFIG_HOME, then to the home folder's .config", () =>
    Effect.gen(function* () {
      const { root, write } = yield* folders;
      yield* write(`${root}/xdg/opencode/opencode.json`, "xdg");
      yield* write(`${root}/home/.config/opencode/opencode.jsonc`, "home");
      yield* write(`${root}/host/.config/opencode/config.json`, "host");
      const read = (environment: NodeJS.ProcessEnv) =>
        OpenCodeRuntime.readOpenCodeUserConfigs(environment).pipe(
          Effect.provideService(HostProcess.HomeDirectory, `${root}/host`),
        );

      expect(yield* read({ XDG_CONFIG_HOME: `${root}/xdg`, HOME: `${root}/home` })).toEqual([
        "xdg",
      ]);
      expect(yield* read({ HOME: `${root}/home` })).toEqual(["home"]);
      expect(yield* read({ USERPROFILE: `${root}/home` })).toEqual(["home"]);
      expect(yield* read({})).toEqual(["host"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

const runtimeLayer = (
  isolation: Omit<AgentIsolationShape, "share">,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) =>
  OpenCodeRuntime.layer.pipe(
    Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    Layer.provide(
      Layer.succeed(
        OpenCodeServerLedger.OpenCodeServerLedger,
        OpenCodeServerLedger.OpenCodeServerLedger.of({
          track: () => Effect.succeed(Effect.void),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(AgentIsolation, {
        share: (_target, file) => Effect.succeed(file),
        ...isolation,
      }),
    ),
  );

describe("startOpenCodeServerProcess in a thread's sandbox", () => {
  const SERVE_ARGS = ["serve", "--hostname=127.0.0.1", "--port=4096"];

  const start = (
    wrap: AgentIsolationShape["wrap"],
    input: {
      readonly environment?: NodeJS.ProcessEnv;
      readonly configs?: ReadonlyArray<string>;
      readonly windowsSignIn?: boolean;
    },
  ) =>
    Effect.gen(function* () {
      const spawned: Array<ChildProcess.StandardCommand> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") return yield* Effect.die("unexpected pipeline");
          spawned.push(command);
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(4242),
            exitCode: Effect.never,
            exitStatus: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.fromEffect(
              (input.windowsSignIn ? Effect.sleep("45 seconds") : Effect.void).pipe(
                Effect.as(
                  new TextEncoder().encode("opencode server listening on http://127.0.0.1:4096\n"),
                ),
              ),
            ),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const server = yield* OpenCodeRuntime.OpenCodeRuntime.pipe(
        Effect.flatMap((runtime) =>
          runtime.startOpenCodeServerProcess({
            binaryPath: "opencode",
            directory: "/work/project",
            port: 4096,
            ...(input.environment === undefined ? {} : { environment: input.environment }),
            verify: () => Effect.succeed("1.0.0"),
            isolation: { threadId: "thread-1", cwd: "/work/project", configs: input.configs },
          }),
        ),
        Effect.provide(
          runtimeLayer({ wrap }, spawner).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom)),
        ),
        // Windows would look the command up on this machine's PATH.
        Effect.provideService(HostProcess.Platform, input.windowsSignIn ? "win32" : "linux"),
      );
      return { server, spawned };
    });

  it.effect("waits for Windows sandbox sign-in before OpenCode is ready", () =>
    Effect.gen(function* () {
      const starting = yield* start(
        () => Effect.succeed({ command: "srt-win.exe", args: ["exec"], env: {} }),
        { windowsSignIn: true, environment: {} },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("45 seconds");
      expect((yield* Fiber.join(starting)).server.url).toBe("http://127.0.0.1:4096");
    }),
  );

  it.effect("starts exactly the sandbox's launch, in the thread's folder", () =>
    Effect.gen(function* () {
      const launch = {
        command: "/sandbox/run",
        args: ["--", "opencode", "serve"],
        env: { ONLY: "this" },
        thisMachine: THIS_MACHINE,
      };
      const wrapped: Array<Parameters<AgentIsolationShape["wrap"]>[0]> = [];
      const { server, spawned } = yield* start(
        (input) => Effect.sync(() => wrapped.push(input)).pipe(Effect.as(launch)),
        {
          environment: {
            OPENCODE_CONFIG_CONTENT: provider("hosted", "https://models.example.com/v1"),
          },
          configs: [provider("llama", "http://127.0.0.1:8080/v1")],
        },
      );

      expect(wrapped).toHaveLength(1);
      expect(wrapped[0]).toMatchObject({
        provider: "opencode",
        threadId: "thread-1",
        command: "opencode",
        args: SERVE_ARGS,
        cwd: "/work/project",
      });
      expect(wrapped[0]?.hosts?.toSorted()).toEqual(["127.0.0.1:8080", "models.example.com:443"]);
      expect(wrapped[0]?.env.OPENCODE_SERVER_PASSWORD).toBe(server.serverPassword);
      expect(JSON.parse(wrapped[0]?.env.OPENCODE_CONFIG_CONTENT ?? "")).toEqual({
        provider: {
          hosted: { options: { baseURL: "https://models.example.com/v1" } },
          llama: { options: { baseURL: "http://127.0.0.1:8080/v1" } },
        },
      });

      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.command).toBe(launch.command);
      expect(spawned[0]?.args).toEqual(launch.args);
      expect(spawned[0]?.options).toMatchObject({
        cwd: "/work/project",
        env: launch.env,
        extendEnv: false,
        shell: false,
      });
      expect(spawned[0]?.options.env).toEqual(launch.env);
      expect(server.thisMachine).toBe(THIS_MACHINE);
    }),
  );

  it.effect("starts the server as it did before when the thread is not sandboxed", () =>
    Effect.gen(function* () {
      const { server, spawned } = yield* start(() => Effect.undefined, {});

      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.command).toBe("opencode");
      expect(spawned[0]?.args).toEqual(SERVE_ARGS);
      expect(spawned[0]?.options.cwd).toBeUndefined();
      expect(spawned[0]?.options.extendEnv).toBe(true);
      expect(spawned[0]?.options.env?.OPENCODE_SERVER_PASSWORD).toBe(server.serverPassword);
      expect(server.thisMachine).toBeUndefined();
    }),
  );

  it.effect("states the local endpoints to the sandbox only, not to a server outside one", () =>
    Effect.gen(function* () {
      const content =
        '{ "provider": { "llama": { "options": { "baseURL": "http://localhost/v1" } } }, } // kept';
      const wrapped: Array<Parameters<AgentIsolationShape["wrap"]>[0]> = [];
      const { spawned } = yield* start(
        (input) => Effect.sync(() => wrapped.push(input)).pipe(Effect.as(undefined)),
        {
          environment: { OPENCODE_CONFIG_CONTENT: content },
          configs: [provider("ollama", "http://127.0.0.1:11434/v1")],
        },
      );

      expect(JSON.parse(wrapped[0]?.env.OPENCODE_CONFIG_CONTENT ?? "")).toEqual({
        provider: {
          llama: { options: { baseURL: "http://localhost:80/v1" } },
          ollama: { options: { baseURL: "http://127.0.0.1:11434/v1" } },
        },
      });
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.options.env?.OPENCODE_CONFIG_CONTENT).toBe(content);
    }),
  );
});

describe("connectToOpenCodeServer at a configured address", () => {
  const SERVER_URL = "http://127.0.0.1:4096";

  const connect = (unsandboxed: Effect.Effect<void, AgentIsolationError>, isolated: boolean) =>
    Effect.gen(function* () {
      const events: Array<unknown> = [];
      const fetch = globalThis.fetch;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          globalThis.fetch = (() => {
            events.push("fetch");
            return Promise.resolve(Response.json({ healthy: true, version: "1.18.18" }));
          }) as typeof fetch;
        }),
        () => Effect.sync(() => void (globalThis.fetch = fetch)),
      );
      const result = yield* OpenCodeRuntime.OpenCodeRuntime.pipe(
        Effect.flatMap((runtime) =>
          runtime.connectToOpenCodeServer({
            binaryPath: "opencode",
            directory: "/work/project",
            serverUrl: SERVER_URL,
            environment: {},
            ...(isolated ? { isolation: { threadId: "thread-1", cwd: "/work/project" } } : {}),
          }),
        ),
        Effect.provide(
          runtimeLayer(
            {
              wrap: () => Effect.die("a server at a configured address is not started"),
              unsandboxed: (input) =>
                Effect.sync(() => events.push(input)).pipe(Effect.andThen(unsandboxed)),
            },
            ChildProcessSpawner.make(() => Effect.die("no process is started")),
          ).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom)),
        ),
        Effect.result,
      );
      return { result, events };
    });

  it.effect("reports the thread as not sandboxed before it contacts the server", () =>
    Effect.gen(function* () {
      const { result, events } = yield* connect(Effect.void, true);

      expect(events).toEqual([
        { provider: "opencode", threadId: "thread-1", reason: OpenCodeRuntime.EXTERNAL_SERVER },
        "fetch",
      ]);
      expect(Result.getOrThrow(result)).toMatchObject({
        url: SERVER_URL,
        version: "1.18.18",
        external: true,
      });
    }),
  );

  it.effect("does not contact the server for a thread that is refused", () =>
    Effect.gen(function* () {
      const { result, events } = yield* connect(
        Effect.fail(new AgentIsolationError({ detail: "refused" })),
        true,
      );

      expect(events).toHaveLength(1);
      const error = Result.getOrThrow(Result.flip(result));
      expect(error).toBeInstanceOf(OpenCodeRuntime.OpenCodeRuntimeError);
      expect(error.detail).toBe("refused");
    }),
  );

  it.effect("reports nothing for a thread that would not be sandboxed", () =>
    Effect.gen(function* () {
      const { result, events } = yield* connect(Effect.void, false);

      expect(events).toEqual(["fetch"]);
      expect(Result.isSuccess(result)).toBe(true);
    }),
  );
});
