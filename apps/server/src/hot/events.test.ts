import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import { layerTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as Ws from "../ws.ts";
import * as LiveBuilds from "./LiveBuilds.ts";
import { BuildRefusedError } from "./load.ts";

const unused = {} as never;
const layerTest = Layer.merge(
  ServerConfig.layerTest("/", { prefix: "t3-live-events-" }),
  ServerLifecycleEvents.layer,
).pipe(Layer.provideMerge(NodeServices.layer));

it.effect("tells only clients that ask about builds, and passes on their answer", () =>
  Effect.gen(function* () {
    const events = yield* ServerLifecycleEvents.ServerLifecycleEvents;
    const { service } = yield* LiveBuilds.make({
      trial: () => Effect.undefined,
      load: () => Effect.fail(new BuildRefusedError({ reason: "never loaded" })),
      showInWindow: () => Effect.succeed(null),
    });
    const client = yield* RpcTest.makeClient(Ws.ServerLifecycleAndTelemetryWsRpcGroup).pipe(
      Effect.provide(
        Ws.layerServerLifecycleAndTelemetryWsRpc(AuthSessionId.make("session")).pipe(
          Layer.merge(
            RpcAuthorization.layer([AuthOrchestrationReadScope, AuthTerminalOperateScope]),
          ),
          Layer.merge(
            RpcInstrumentation.makeRpcInstrumentationLayer({
              userAgent: undefined,
              surface: undefined,
            }),
          ),
          Layer.provide(
            Layer.mergeAll(
              layerTestAnalytics,
              Layer.succeed(BackgroundPolicy.BackgroundPolicy, unused),
              Layer.succeed(ResourceTelemetry.ResourceTelemetry, unused),
              Layer.succeed(LiveBuilds.LiveBuilds, service),
              Layer.succeed(ServerLifecycleEvents.ServerLifecycleEvents, events),
            ),
          ),
        ),
      ),
    );
    yield* events.publish({
      version: 1,
      type: "liveBuild",
      payload: { running: null, change: null, problem: null, finishing: 0 },
    });
    yield* events.publish({
      version: 1,
      type: "legacyThreadMigration",
      payload: { status: "complete", totalThreadCount: 0 },
    });
    const typesFor = (input: { readonly liveBuilds?: boolean }, count: number) =>
      client[WS_METHODS.subscribeServerLifecycle](input).pipe(
        Stream.take(count),
        Stream.map(({ type }) => type),
        Stream.runCollect,
      );
    assert.deepStrictEqual(yield* typesFor({ liveBuilds: true }, 2), [
      "liveBuild",
      "legacyThreadMigration",
    ]);
    assert.deepStrictEqual(yield* typesFor({}, 1), ["legacyThreadMigration"]);

    const refused = yield* Effect.flip(
      client[WS_METHODS.serverAnswerLiveBuild]({ hash: "ab12", approve: true }),
    );
    const expected = { reason: "This server cannot swap its code while it runs." };
    assert.deepInclude(refused, expected);
    assert.deepInclude(
      yield* Effect.flip(client[WS_METHODS.serverRollbackLiveBuild]({})),
      expected,
    );
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
