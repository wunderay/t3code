import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  mcpClientScopes,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import { LiveBuildError } from "@t3tools/contracts/liveBuilds";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as LiveBuildsHttp from "./http.ts";
import * as LiveBuilds from "./LiveBuilds.ts";

class LiveBuildsTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.liveBuilds,
) {}

const build = { hash: "ab12", folder: "/checkout/dist" };
const status = { running: null, change: null, problem: null, finishing: 0 };

it.effect("only sessions that may use a terminal can ask for a build", () =>
  Effect.gen(function* () {
    let scopes: ReadonlyArray<AuthEnvironmentScope> = [];
    const calls: Array<string> = [];
    const routes = HttpApiBuilder.layer(LiveBuildsTestApi).pipe(
      Layer.provide(LiveBuildsHttp.layer),
      Layer.provide(
        Layer.succeed(LiveBuilds.LiveBuilds, {
          status: Effect.sync(() => (calls.push("status"), status)),
          request: (folder) => Effect.sync(() => (calls.push(`request ${folder}`), build)),
          answer: () => Effect.die("only asked for over the WebSocket"),
          rollback: Effect.suspend(() => {
            calls.push("rollback");
            return Effect.fail(new LiveBuildError({ reason: "Nothing was undone." }));
          }),
        }),
      ),
      Layer.provide(
        Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
          Effect.suspend(() =>
            Effect.provideService(effect, EnvironmentAuthenticatedPrincipal, {
              sessionId: AuthSessionId.make("session"),
              subject: "test",
              method: "bearer-access-token",
              scopes: new Set(scopes),
            }),
          ),
        ),
      ),
      Layer.provide(HttpPlatform.layer),
      Layer.provide(Etag.layerWeak),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const ask = (path: string, body?: object) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://localhost/api/live${path}`, {
            method: path === "" ? "GET" : "POST",
            headers: { "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        );
        return { code: response.status, answer: (await response.json()) as unknown };
      });
    const everything = Effect.all([
      ask(""),
      ask("/request", { folder: build.folder }),
      ask("/rollback"),
    ]);

    // What an outside agent with full access holds, and a session that may only run agents.
    for (const refused of [mcpClientScopes("full-access"), [AuthOrchestrationOperateScope]]) {
      scopes = refused;
      assert.deepStrictEqual(
        (yield* everything).map(({ code }) => code),
        [403, 403, 403],
      );
    }
    assert.deepStrictEqual(calls, []);

    scopes = [AuthTerminalOperateScope];
    const [read, requested, rolledBack] = yield* everything;
    assert.deepStrictEqual(read, { code: 200, answer: status });
    assert.deepStrictEqual(requested, { code: 200, answer: build });
    assert.deepStrictEqual(rolledBack, {
      code: 409,
      answer: { _tag: "LiveBuildError", reason: "Nothing was undone." },
    });
    assert.deepStrictEqual(calls, ["status", `request ${build.folder}`, "rollback"]);
  }).pipe(Effect.scoped),
);
