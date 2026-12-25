import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { LiveBuildError, type LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as CliError from "effect/cli/CliError";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { rollbackOffline, TRIAL_PROBLEM } from "../hot/LiveBuilds.ts";
import { type CliAuthLocationFlags, projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { expandHomePath } from "../os-jank.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import * as RunningServer from "./runningServer.ts";

const isLiveBuildError = Schema.is(LiveBuildError);
const POLL = "3 seconds";
const failWith = (message: string) =>
  Effect.fail(new CliError.UserError({ cause: message, userMessage: message }));

const nameOf = (build: LiveBuildStatus["running"]) =>
  build === null
    ? "the installed version"
    : `build ${build.hash.slice(0, 12)} from ${build.folder}`;

const describeStatus = ({ running, change, problem, finishing }: LiveBuildStatus) =>
  [
    `T3 Code runs ${nameOf(running)}.`,
    change?.step === "approval" &&
      `Waiting for you to allow ${nameOf(change.build)} in the T3 Code app.`,
    change?.step === "trial" && `Trying ${nameOf(change.build)} apart from your work.`,
    change?.step === "handover" && `Handing over to ${nameOf(change.build)}.`,
    problem !== null && problem,
    finishing > 0 && "What was running before still finishes the work it began.",
  ]
    .filter((line) => line !== false)
    .join("\n");

const scopes = [AuthTerminalOperateScope];
const status = RunningServer.changeState({
  scopes,
  viaServer: (client) => client.liveBuilds.status({ headers: {} }),
  locally: failWith("T3 Code is not running. Start it first."),
});

/** Prints each step until the change is over, and fails if it did not happen. */
export const follow = Effect.fn("cli.live.follow")(function* <E, R>(
  read: Effect.Effect<LiveBuildStatus, E, R>,
) {
  let printed = "";
  while (true) {
    const current = yield* read;
    const text = describeStatus(current);
    if (current.change === null) {
      return yield* current.problem === null ? Console.log(text) : failWith(text);
    }
    if (text !== printed) yield* Console.log((printed = text));
    yield* Effect.sleep(POLL);
  }
});

/** `follow` with one sign-in, however long it takes someone to allow the build. */
const followServer = Effect.gen(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  const running = yield* readLiveServerRuntimeState(serverRuntimeStatePath);
  if (Option.isNone(running)) return yield* follow(status);
  const client = yield* RunningServer.serverClient(running.value.origin, scopes, Duration.days(1));
  const poll = client.liveBuilds.status({ headers: {} }).pipe(Effect.timeout("30 seconds"));
  // Without an answer `status` finds the server that runs now, or says that none does.
  yield* follow(Effect.catch(poll, () => status));
}).pipe(Effect.scoped);

const withServer = Effect.fn("cli.live")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
    quietLogs: true,
  });
  return yield* run.pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(ServerConfig.layer(config))),
    ),
    Effect.catchIf(isLiveBuildError, ({ reason }) => failWith(reason)),
  );
});

const applyCommand = Command.make("apply", {
  ...projectLocationFlags,
  build: Argument.String("build").pipe(
    Argument.withDescription("The build's folder: apps/server/dist of a T3 Code checkout."),
  ),
}).pipe(
  Command.withDescription(
    "Run your own build of T3 Code in place of the running one. Agents keep working. You allow each build once, in the T3 Code app.",
  ),
  Command.withHandler(({ build, ...flags }) => {
    const apply = Effect.gen(function* () {
      const folder = (yield* Path.Path).resolve(yield* expandHomePath(build));
      yield* RunningServer.changeState({
        scopes,
        viaServer: (client) => client.liveBuilds.request({ headers: {}, payload: { folder } }),
        locally: failWith("T3 Code is not running. Start it first."),
      });
      yield* followServer;
    });
    return withServer(flags, apply);
  }),
);

const reportOffline = ({ next, problem }: Effect.Success<typeof rollbackOffline>) => {
  const text = `T3 Code will start with ${nameOf(next)}.`;
  return problem === null ? Console.log(text) : failWith(`${text}\n${problem}`);
};

const rollbackCommand = Command.make("rollback", projectLocationFlags).pipe(
  Command.withDescription("Go back to the build before, or to the installed version."),
  Command.withHandler((flags) =>
    withServer(
      flags,
      RunningServer.changeState({
        scopes,
        viaServer: (client) => Effect.as(client.liveBuilds.rollback({ headers: {} }), undefined),
        locally: rollbackOffline,
      }).pipe(
        Effect.flatMap((offline) =>
          offline === undefined ? followServer : reportOffline(offline),
        ),
      ),
    ),
  ),
);

const statusCommand = Command.make("status", projectLocationFlags).pipe(
  Command.withDescription("Show which build runs, and what became of the last one."),
  Command.withHandler((flags) =>
    withServer(
      flags,
      Effect.flatMap(status, (current) => Console.log(describeStatus(current))),
    ),
  ),
);

export const liveCommand = Command.make("live").pipe(
  Command.withDescription("Change T3 Code while it runs, without stopping your agents."),
  Command.withSubcommands([applyCommand, rollbackCommand, statusCommand]),
);

/** The process LiveBuilds.ts tries a build in. It ends without closing what the trial started. */
export const liveTrialCommand = Command.make("__live-trial", {
  live: Argument.String("live"),
  hash: Argument.String("hash"),
  home: Argument.String("home"),
}).pipe(
  Command.unlisted,
  Command.withHandler(({ live, hash, home }) =>
    Effect.promise(() => import("../hot/trial.ts")).pipe(
      Effect.flatMap(({ runTrial }) => runTrial(live, hash, home)),
      Effect.match({ onSuccess: () => undefined, onFailure: (error) => error.message }),
      Effect.flatMap((problem) =>
        Effect.sync(() => {
          const line =
            problem === undefined ? "" : `\n${TRIAL_PROBLEM}${problem.replaceAll("\n", " ")}\n`;
          process.stdout.write(line, () => process.exit(problem === undefined ? 0 : 1));
        }),
      ),
      Effect.andThen(Effect.never),
    ),
  ),
);
