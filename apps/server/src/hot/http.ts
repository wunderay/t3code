import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { requireEnvironmentScope } from "../auth/http.ts";
import * as LiveBuilds from "./LiveBuilds.ts";

// A build runs outside every sandbox, as a terminal does. Guests, linked environments and
// sandboxed agents hold no session with this scope.
const authorized = requireEnvironmentScope(AuthTerminalOperateScope);

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "liveBuilds",
  Effect.fnUntraced(function* (handlers) {
    const builds = yield* LiveBuilds.LiveBuilds;
    return handlers
      .handle("status", () => Effect.andThen(authorized, builds.status))
      .handle("request", ({ payload }) =>
        Effect.andThen(authorized, builds.request(payload.folder)),
      )
      .handle("rollback", () => Effect.andThen(authorized, builds.rollback));
  }),
);
