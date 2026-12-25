import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Generation from "../hot/Generation.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";

const WhichToolkit = Toolkit.make(
  Tool.make("which", {
    description: "Names the generation that answers.",
    success: Schema.Struct({ generation: Schema.Number }),
  }),
);

const environmentId = EnvironmentId.make("environment-mcp-resume");
const layerSessionRegistry = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(environmentId),
      getDescriptor: Effect.succeed(descriptorOf(environmentId, "MCP resume test")),
    }),
  ),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(NodeHttpServer.layerTest),
);

const setup = Effect.gen(function* () {
  const registryContext = yield* Layer.build(layerSessionRegistry);
  const { config } = yield* Context.get(
    registryContext,
    McpSessionRegistry.McpSessionRegistry,
  ).issue({
    threadId: ThreadId.make("thread-resume"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    capabilities: new Set(["orchestration"]),
  });
  const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
  const initializes = yield* Generation.kept(
    "mcp sessions",
    1,
    Effect.sync(() => new Map<string, string>()),
  ).pipe(Effect.provideService(Generation.Host, host));
  const start = (generation: number) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            McpHttpServer.layerMcpTransport(
              McpHttpServer.toolkitRegistration(
                WhichToolkit,
                McpToolAccess.toLayer(WhichToolkit, {
                  which: McpToolAccess.reads(() => Effect.succeed({ generation })),
                }),
              ),
            ).pipe(
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(Layer.succeedContext(registryContext)),
              Layer.provide(Layer.succeed(Generation.Host, host)),
            ),
            { disableLogger: true },
          ),
        ),
        ({ dispose }) => Effect.promise(dispose),
      ),
      ({ handler, dispose }) => {
        const send = (session: string | undefined, init: RequestInit) =>
          Effect.promise(() =>
            handler(
              new Request("http://t3.test/mcp", {
                ...init,
                headers: {
                  accept: "application/json, text/event-stream",
                  authorization: config.authorizationHeader,
                  "content-type": "application/json",
                  ...(session === undefined ? {} : { "mcp-session-id": session }),
                },
              }),
            ),
          );
        const post = (session: string | undefined, message: object) =>
          send(session, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", ...message }) });
        const call = Effect.fnUntraced(function* (session: string) {
          const response = yield* post(session, {
            id: 2,
            method: "tools/call",
            params: { name: "which", arguments: {} },
          });
          const text = yield* Effect.promise(() => response.text());
          return {
            status: response.status,
            generation: /"generation\\?":(\d)/.exec(text)?.[1],
          };
        });
        return {
          call,
          close: Effect.promise(dispose),
          end: (session: string) =>
            Effect.map(send(session, { method: "DELETE" }), ({ status }) => status),
          initialize: (padding = {}) =>
            Effect.map(
              post(undefined, {
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "agent", version: "1.0.0" },
                  ...padding,
                },
              }),
              (response) => response.headers.get("mcp-session-id")!,
            ),
        };
      },
    );
  return { start, initializes };
});

it.live("an agent's MCP session goes on in the next generation, with its tools", () =>
  Effect.gen(function* () {
    const { start } = yield* setup;
    const first = yield* start(1);
    const session = yield* first.initialize();
    expect(yield* first.call(session)).toEqual({ status: 200, generation: "1" });

    const second = yield* start(2);
    expect(
      yield* Effect.all([second.call(session), second.call(session)], { concurrency: 2 }),
    ).toEqual([
      { status: 200, generation: "2" },
      { status: 200, generation: "2" },
    ]);
    yield* first.close;
    expect(yield* second.call(session)).toEqual({ status: 200, generation: "2" });
    // The third knows it only from what the first one kept.
    const third = yield* start(3);
    expect(yield* third.call(session)).toEqual({ status: 200, generation: "3" });
  }).pipe(Effect.scoped),
);

it.live("an MCP session that ended does not come back in any generation", () =>
  Effect.gen(function* () {
    const { start } = yield* setup;
    const first = yield* start(1);
    const second = yield* start(2);
    const resumed = yield* first.initialize();
    yield* second.call(resumed);
    expect(yield* second.end(resumed)).toBe(204);
    expect((yield* second.call(resumed)).status).toBe(404);

    const untouched = yield* first.initialize();
    expect(yield* second.end(untouched)).toBe(204);
    expect((yield* second.call(untouched)).status).toBe(404);
    expect((yield* second.call("never-seen")).status).toBe(404);
    expect(yield* second.end("never-seen")).toBe(404);
  }).pipe(Effect.scoped),
);

it.live("a session the next generation refuses to start again is unknown to it", () =>
  Effect.gen(function* () {
    const { start, initializes } = yield* setup;
    const first = yield* start(1);
    const session = yield* first.initialize();
    initializes.set(session, "{}");
    const second = yield* start(2);
    expect((yield* second.call(session)).status).toBe(404);
  }).pipe(Effect.scoped),
);

it.live("an oversized initialize is served, but not kept for the next generation", () =>
  Effect.gen(function* () {
    const { start, initializes } = yield* setup;
    const first = yield* start(1);
    const session = yield* first.initialize({ padding: "x".repeat(8_192) });
    expect(yield* first.call(session)).toEqual({ status: 200, generation: "1" });
    expect(initializes.size).toBe(0);
    const second = yield* start(2);
    expect((yield* second.call(session)).status).toBe(404);
    expect(yield* first.end(session)).toBe(204);
  }).pipe(Effect.scoped),
);
