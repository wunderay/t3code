/**
 * Runs the installed server in a process and a T3 home of its own, and hands it over to a copied
 * build, before the running server does. That process ends with the trial.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerConfig from "../config.ts";
import { layerServer } from "../serverStartup.ts";
import { answersApps } from "./check.ts";
import type { DutyRecord } from "./Duty.ts";
import * as Generation from "./Generation.ts";
import * as Handover from "./Handover.ts";
import { installedUrl } from "./installedApp.ts";
import { contract } from "./liveBuild.ts";
import { attempt, BuildRefusedError, type LiveBuildModule, loadBuild, loadModule } from "./load.ts";
import { recordBuilds, UNITS, unlistedUnits } from "./units.ts";

/** Why a build cannot run where this server can go back to its own. */
export const contractProblem = (
  theirs: LiveBuildModule["contract"],
  ours: LiveBuildModule["contract"],
) => {
  if (theirs.protocol !== ours.protocol) {
    return "It speaks another version of the protocol, so apps that are open could not follow. Install it as an update instead.";
  }
  if (theirs.migrations.join() !== ours.migrations.join()) {
    return "Its database migrations differ from the installed version's, so there would be no way back. Install it as an update instead.";
  }
  return undefined;
};

/** Services the new build adds without saying how they are swapped. */
export const unlistedProblem = (
  theirs: ReadonlyArray<string>,
  ours: ReadonlyArray<string>,
): string | undefined => {
  const added = theirs.filter((key) => !ours.includes(key));
  return added.length === 0
    ? undefined
    : `It has services that apps/server/src/hot/units.ts does not list: ${added.join(", ")}.`;
};

/** Only those this server does not list: a listed one can be its own, which the build dropped. */
export const addModuleStates = (built: Map<string, Set<unknown>>) => {
  for (const name of Generation.moduleStates.keys()) {
    const key = `modules/${name}`;
    if (UNITS[key] === undefined) built.set(key, new Set());
  }
};

/** Keeps what a build consists of before an app connects: each connection builds more, of its own. */
export const beforeApps = (built: Map<string, Set<unknown>>, check: typeof answersApps) => {
  let kept: typeof built | undefined;
  return {
    check: (duty: DutyRecord) =>
      Effect.suspend(() => {
        kept ??= new Map(built);
        return check(duty);
      }),
    built: () => kept ?? built,
  };
};

export const runTrial = Effect.fn("LiveBuilds.runTrial")(function* (
  live: string,
  hash: string,
  home: string,
) {
  const next = yield* attempt(() => loadModule(live, hash, installedUrl()));
  const problem = contractProblem(next.contract, contract);
  if (problem !== undefined) return yield* new BuildRefusedError({ reason: problem });

  const ours = recordBuilds();
  const trial = beforeApps(next.recordBuilds(), answersApps);
  yield* Effect.gen(function* () {
    const config = yield* ServerConfig.makeTest(home, `${home}/t3`);
    yield* Effect.gen(function* () {
      const first = yield* Handover.buildOf(
        layerServer.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              NetService.layer,
              FetchHttpClient.layer,
            ),
          ),
        ),
      );
      const server = yield* Handover.make(first, Layer.makeMemoMapUnsafe(), {
        probation: "2 seconds",
        check: trial.check,
      });
      const build = yield* attempt(() => loadBuild(live, hash, server.installed));
      addModuleStates(ours);
      yield* server.next(build);
    }).pipe(
      Effect.provideService(ServerConfig.ServerConfig, {
        ...config,
        host: "127.0.0.1",
        noBrowser: true,
        shellEnvironmentPrepared: true,
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

  const theirs = trial.built();
  addModuleStates(theirs);
  const unlisted = unlistedProblem(next.unlistedUnits(theirs), unlistedUnits(ours));
  if (unlisted !== undefined) return yield* new BuildRefusedError({ reason: unlisted });
});
