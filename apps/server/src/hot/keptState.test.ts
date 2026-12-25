import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  EnvironmentId,
  RpcClientId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import { agentTools } from "../mcp/resolveAgentTools.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ResourceAttribution from "../resourceTelemetry/ResourceAttribution.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Generation from "./Generation.ts";

/** `layer` in a generation that has closed since the test used it, and in the next one. */
const generations = Effect.fnUntraced(function* <A, E, R>(layer: Layer.Layer<A, E, R>) {
  const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
  const start = Effect.gen(function* () {
    const scope = yield* Scope.make();
    const services = yield* Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope).pipe(
      Effect.provideService(Generation.Host, host),
    );
    return { services, close: Scope.close(scope, Exit.void) };
  });
  const first = yield* start;
  const second = yield* start;
  yield* Effect.addFinalizer(() => second.close);
  return { first: first.services, second: second.services, closeFirst: first.close };
});

const threadId = ThreadId.make("thread");
const layerDependencies = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  McpClientOAuth.layer.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(ServerSecretStore.layer),
  ),
  ServerSettings.layerTest({}),
  Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make()),
  Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("environment")),
  }),
).pipe(
  Layer.provideMerge(
    Layer.effect(
      ServerConfig.ServerConfig,
      Effect.map(ServerConfig.ServerConfig, (config) => ({
        ...config,
        desktopBootstrapToken: "desktop-token",
      })),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-kept-state-" }))),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(layerDependencies)("state that outlives the code of its service", (it) => {
  it.effect("browser tabs, and who follows them", () =>
    Effect.gen(function* () {
      const { first, second, closeFirst } = yield* generations(PreviewManager.layer);
      const before = Context.get(first, PreviewManager.PreviewManager);
      const after = Context.get(second, PreviewManager.PreviewManager);
      const events = yield* before.subscribeEvents;
      const closing: Array<string> = [];
      yield* before.registerBeforeClose((tabs) =>
        Effect.sync(() => void closing.push(...tabs.map(({ tabId }) => tabId))),
      );
      const { tabId } = yield* before.open({ threadId, url: "localhost:5173" });
      yield* closeFirst;
      assert.deepStrictEqual(yield* after.list({ threadId }), yield* before.list({ threadId }));
      yield* after.close({ threadId, tabId });
      assert.deepStrictEqual(closing, [tabId]);
      const heard = yield* PubSub.takeUpTo(events, 9);
      assert.deepStrictEqual(
        heard.map(({ type }) => type),
        ["opened", "closed"],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("the turns that keep a browser tab in front", () =>
    Effect.gen(function* () {
      const { first, second } = yield* generations(PreviewAgentActivity.layer);
      const end = yield* Context.get(first, PreviewAgentActivity.PreviewAgentActivity).begin(
        threadId,
      );
      const after = Context.get(second, PreviewAgentActivity.PreviewAgentActivity);
      assert.isTrue(yield* after.active(threadId));
      yield* end;
      assert.isFalse(yield* after.active(threadId));
    }).pipe(Effect.scoped),
  );

  it.effect("what each client looks at", () =>
    Effect.gen(function* () {
      const { first, second, closeFirst } = yield* generations(BackgroundPolicy.layer);
      const scope = { type: "thread", threadId } as const;
      yield* Context.get(first, BackgroundPolicy.BackgroundPolicy).reportClientActivity(
        AuthSessionId.make("session"),
        RpcClientId.make(1),
        {
          clientId: "client",
          clientKind: "web",
          visible: true,
          focused: true,
          recentlyInteracted: true,
          scopes: [scope],
          observedAt: yield* DateTime.now,
        },
      );
      yield* closeFirst;
      const after = Context.get(second, BackgroundPolicy.BackgroundPolicy);
      assert.isTrue(yield* after.shouldRunScopeWork(scope));
      yield* TestClock.adjust("2 minutes");
      assert.lengthOf((yield* after.snapshot).leases, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("the disk and network use counted so far", () =>
    Effect.gen(function* () {
      const { first, second, closeFirst } = yield* generations(ResourceAttribution.layer);
      const use = { component: "server-trace", operation: "append", logicalWriteBytes: 2 };
      yield* Context.get(first, ResourceAttribution.ResourceAttribution).record(use);
      yield* closeFirst;
      const after = Context.get(second, ResourceAttribution.ResourceAttribution);
      yield* after.record(use);
      assert.strictEqual((yield* after.snapshot).entries[0]?.logicalWriteBytes, 4);
    }).pipe(Effect.scoped),
  );

  it.effect("the agents an update of their program waits for", () =>
    Effect.gen(function* () {
      const { first, second } = yield* generations(ProviderInstallationGate.layer);
      const instanceId = ProviderInstanceId.make("codex");
      const working = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const order: Array<string> = [];
      const agent = yield* Context.get(first, ProviderInstallationGate.ProviderInstallationGate)
        .execute(
          instanceId,
          Deferred.succeed(working, undefined).pipe(
            Effect.andThen(Deferred.await(finish)),
            Effect.andThen(Effect.sync(() => order.push("agent"))),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(working);
      const update = yield* Context.get(second, ProviderInstallationGate.ProviderInstallationGate)
        .update(
          [instanceId],
          Effect.sync(() => order.push("update")),
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(order, []);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(agent);
      yield* Fiber.join(update);
      assert.deepStrictEqual(order, ["agent", "update"]);
    }).pipe(Effect.scoped),
  );

  it.effect("the MCP servers each agent reaches through T3 Code", () =>
    Effect.gen(function* () {
      const { first, second, closeFirst } = yield* generations(McpGateway.layer);
      const before = Context.get(first, McpGateway.McpGateway);
      yield* before.route({
        enabled: true,
        providerInstanceId: ProviderInstanceId.make("codex"),
        threadId,
        credentialId: "credential",
        endpoint: "http://127.0.0.1/mcp",
        authorizationHeader: "Bearer token",
        tools: agentTools(
          [
            {
              name: "tracker",
              transport: { type: "http", url: "https://tracker.test/mcp", headers: [] },
            },
          ],
          [],
          [],
        ),
      });
      yield* closeFirst;
      const after = Context.get(second, McpGateway.McpGateway);
      assert.deepStrictEqual(yield* after.threadsOffering("tracker"), [threadId]);
      yield* after.revokeCredential("credential");
      assert.deepStrictEqual(yield* before.threadsOffering("tracker"), []);
    }).pipe(Effect.scoped),
  );

  it.effect("who is connected, and hears that a sign-in ended", () =>
    Effect.gen(function* () {
      const { first, second } = yield* generations(SessionStore.layer);
      const before = Context.get(first, SessionStore.SessionStore);
      const after = Context.get(second, SessionStore.SessionStore);
      const { sessionId } = yield* before.issue({ ttl: Duration.hours(1) });
      yield* before.markConnected(sessionId);
      assert.isTrue((yield* after.listActive()).find((s) => s.sessionId === sessionId)?.connected);
      const heard = yield* before.streamChanges.pipe(
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
        Effect.forkChild({ startImmediately: true }),
      );
      assert.isTrue(yield* after.revoke(sessionId));
      assert.deepStrictEqual(yield* Fiber.join(heard), { type: "clientRemoved", sessionId });
    }).pipe(Effect.scoped),
  );

  it.effect("the desktop app's pairing, which a build does not extend", () =>
    Effect.gen(function* () {
      const { first, second, closeFirst } = yield* generations(
        Layer.unwrap(Effect.as(TestClock.adjust("23 hours"), PairingGrantStore.layer)),
      );
      yield* closeFirst;
      const after = Context.get(second, PairingGrantStore.PairingGrantStore);
      assert.notStrictEqual(Context.get(first, PairingGrantStore.PairingGrantStore), after);
      yield* after.consume("desktop-token");
      yield* TestClock.adjust("2 hours");
      assert.strictEqual(
        (yield* Effect.flip(after.consume("desktop-token"))).message,
        "Bootstrap credential expired.",
      );
    }).pipe(Effect.scoped),
  );
});
