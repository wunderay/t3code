/** What a built server gives the one that runs it: load.ts imports this as `live-build.mjs`. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import * as NetService from "@t3tools/shared/Net";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerConfig from "../config.ts";
import { migrationManifest, SCHEDULED_TASK_MODE_LIMIT } from "../persistence/Migrations.ts";
import { layerServer } from "../serverStartup.ts";
import * as Handover from "./Handover.ts";
import type { LiveBuildModule } from "./load.ts";

export { recordBuilds, unlistedUnits } from "./units.ts";

export const contract: LiveBuildModule["contract"] = {
  protocol: ORCHESTRATION_PROTOCOL_VERSION,
  migrations: [
    ...migrationManifest.map((migration) => migration.join(" ")),
    SCHEDULED_TASK_MODE_LIMIT,
  ],
};

export const makeBuild: LiveBuildModule["makeBuild"] = (context, staticDir) =>
  Effect.runSync(
    Handover.buildOf(
      layerServer.pipe(
        Layer.provide(
          Layer.effect(
            ServerConfig.ServerConfig,
            Effect.map(ServerConfig.ServerConfig, (config) => ({
              ...config,
              staticDir: staticDir ?? config.staticDir,
            })),
          ),
        ),
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            NetService.layer,
            FetchHttpClient.layer,
          ),
        ),
      ),
    ).pipe(Effect.provideContext(context as Context.Context<ServerConfig.ServerConfig>)),
  );
