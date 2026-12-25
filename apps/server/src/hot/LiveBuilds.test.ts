import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LiveBuildError, LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as Generation from "./Generation.ts";
import type { Build } from "./Handover.ts";
import * as LiveBuilds from "./LiveBuilds.ts";
import { BuildRefusedError } from "./load.ts";

const asBuild = (name: string) => ({ name }) as unknown as Build;

const layerHome = Layer.merge(
  ServerConfig.layerTest("/", { prefix: "t3-live-builds-" }),
  ServerLifecycleEvents.layer,
).pipe(Layer.provideMerge(NodeServices.layer));

/** A process on this T3 home, with `log` of what its builds went through. */
const startProcess = Effect.fn(function* (version = "1.0.0", url = "file:///app/dist/server.mjs") {
  const log: Array<string> = [];
  const fails: { trial?: string; load?: string; next?: string; window?: string } = {};
  const holds = { next: Promise.resolve() };
  const started = Promise.withResolvers<void>();
  const scope = yield* Scope.make();
  const events = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  const onProgress = new Set<() => void>();
  const finishing = { count: 1 };
  const host = Generation.makeHost(Layer.makeMemoMapUnsafe(), {
    build: asBuild("installed"),
    version,
    url,
    context: yield* Effect.context(),
    finishing: () => finishing.count,
    oldThreads: () => [ThreadId.make("replying")],
    onProgress,
    next: async (build) => {
      log.push(`run ${(build as unknown as { name: string }).name}`);
      started.resolve();
      await holds.next;
      if (fails.next !== undefined) throw new Error(fails.next);
    },
  });
  const { service, resume } = yield* LiveBuilds.make({
    trial: ({ folder }) =>
      Effect.sync(() => {
        log.push(`try ${folder.split("/").at(-1)}`);
        return fails.trial;
      }),
    load: ({ folder }) =>
      fails.load === undefined
        ? Effect.succeed(asBuild(folder.split("/").at(-1)!))
        : Effect.fail(new BuildRefusedError({ reason: fails.load })),
    showInWindow: (build, replaced) =>
      Effect.sync(() => {
        const name = (shown: typeof build) => shown?.folder.split("/").at(-1) ?? "installed";
        log.push(`window ${name(replaced)} -> ${name(build)}`);
        return fails.window ?? null;
      }),
  }).pipe(Effect.provideService(Generation.Host, host), Scope.provide(scope));

  /** Waits until no change is in progress. */
  const settled = Stream.concat(
    Stream.fromEffect(service.status),
    events.stream.pipe(
      Stream.filter((event) => event.type === "liveBuild"),
      Stream.map((event) => event.payload as LiveBuildStatus),
    ),
  ).pipe(
    Stream.filter(({ change }) => change === null),
    Stream.runHead,
    Effect.andThen(service.status),
  );
  const running = Effect.map(settled, ({ running }) => running?.folder.split("/").at(-1) ?? null);
  const apply = Effect.fn(function* (folder: string) {
    const { hash } = yield* service.request(folder);
    yield* service.answer({ hash, approve: true });
    return yield* running;
  });
  const reasonOf = <A>(effect: Effect.Effect<A, LiveBuildError>) =>
    Effect.map(Effect.flip(effect), ({ reason }) => reason);
  return {
    log,
    fails,
    holds,
    onProgress,
    finishing,
    events,
    service,
    resume,
    settled,
    running,
    apply,
    reasonOf,
    started: Effect.promise(() => started.promise),
    stop: Scope.close(scope, Exit.void),
  };
});

const makeBuildFolder = Effect.fn(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(yield* fs.makeTempDirectoryScoped(), name);
  yield* fs.makeDirectory(folder);
  yield* fs.writeFileString(path.join(folder, "live-build.mjs"), `export const name = "${name}";`);
  return folder;
});

const copies = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const names = yield* fs.readDirectory(yield* LiveBuilds.liveFolder);
  return names.filter((name) => /^[0-9a-f]{64}$/.test(name));
});

it.effect("nothing of a build runs before a person allows exactly that build", () =>
  Effect.gen(function* () {
    const { log, service, running, reasonOf } = yield* startProcess();
    const folder = yield* makeBuildFolder("one");
    const { hash } = yield* service.request(folder);
    const asking = { build: { hash, folder }, step: "approval" as const, asked: 1 };
    assert.deepStrictEqual((yield* service.status).change, asking);
    // Asked for again, it tells clients so: one of them may have closed the question.
    yield* service.request(folder);
    assert.deepStrictEqual((yield* service.status).change, { ...asking, asked: 2 });
    const newer = yield* service.request(yield* makeBuildFolder("two"));
    assert.strictEqual(
      yield* reasonOf(service.answer({ hash, approve: true })),
      "That build no longer waits.",
    );
    assert.deepStrictEqual(log, []);

    yield* service.answer({ hash: newer.hash, approve: true });
    assert.strictEqual(yield* running, "two");
    assert.deepStrictEqual(log, ["try two", "run two", "window installed -> two"]);
    const { finishing, oldThreads } = yield* service.status;
    assert.deepStrictEqual([finishing, oldThreads], [1, ["replying"]]);
    // The one that was replaced while it waited is gone with the next request.
    assert.deepStrictEqual(yield* copies, [newer.hash]);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("a request does not delete what another one still copies", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { service } = yield* startProcess();
    const large = yield* makeBuildFolder("large");
    for (let count = 0; count < 300; count++) {
      yield* fs.writeFileString(path.join(large, `${count}.mjs`), "");
    }
    const small = yield* makeBuildFolder("small");
    const [, { hash }] = yield* Effect.all([service.request(small), service.request(large)], {
      concurrency: "unbounded",
    });
    assert.strictEqual((yield* service.status).change?.build?.hash, hash);
    const copy = path.join(yield* LiveBuilds.liveFolder, hash);
    assert.lengthOf(yield* fs.readDirectory(copy), 301);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("a build that is not allowed never runs", () =>
  Effect.gen(function* () {
    const { log, service } = yield* startProcess();
    const { hash } = yield* service.request(yield* makeBuildFolder("one"));
    yield* service.answer({ hash, approve: false });
    const { change, problem, running } = yield* service.status;
    assert.deepStrictEqual(
      [change, problem, running],
      [null, "You did not allow the build.", null],
    );
    assert.deepStrictEqual(log, []);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect(
  "a build that fails its trial, does not load or does not run leaves the server alone",
  () =>
    Effect.gen(function* () {
      const { log, fails, service, apply } = yield* startProcess();
      const folder = yield* makeBuildFolder("one");
      fails.trial = "It lists no service.";
      assert.isNull(yield* apply(folder));
      assert.strictEqual(
        (yield* service.status).problem,
        "The build failed its trial. It lists no service.",
      );
      assert.deepStrictEqual(log.splice(0), ["try one"]);

      delete fails.trial;
      fails.load = "Its files have changed.";
      assert.isNull(yield* apply(folder));
      assert.strictEqual((yield* service.status).problem, "Its files have changed.");
      assert.deepStrictEqual(log.splice(0), ["try one"]);

      delete fails.load;
      fails.next = "It stopped answering.";
      assert.isNull(yield* apply(folder));
      assert.strictEqual((yield* service.status).problem, "It stopped answering.");
      assert.deepStrictEqual(log.splice(0), ["try one", "run one"]);
    }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("says what a rollback returns to, and when the replaced build is done", () =>
  Effect.gen(function* () {
    const { service, apply, onProgress, finishing, events } = yield* startProcess();
    assert.isUndefined((yield* service.status).before);
    const one = yield* makeBuildFolder("one");
    yield* apply(one);
    assert.isNull((yield* service.status).before);
    yield* apply(yield* makeBuildFolder("two"));
    assert.strictEqual((yield* service.status).before?.folder, one);

    const finished = yield* events.stream.pipe(
      Stream.filter(({ type, payload }) => type === "liveBuild" && payload.finishing === 0),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    finishing.count = 0;
    for (const listener of onProgress) listener();
    yield* Fiber.join(finished);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect(
  "keeps the files of every build that ran, which open pages and old replies still read",
  () =>
    Effect.gen(function* () {
      const { service, apply } = yield* startProcess();
      for (const name of ["one", "two", "three"]) yield* apply(yield* makeBuildFolder(name));
      yield* service.request(yield* makeBuildFolder("four"));
      assert.lengthOf(yield* copies, 4);
    }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("rollback goes to the build before, then to the installed version", () =>
  Effect.gen(function* () {
    const { log, fails, service, apply, running, reasonOf } = yield* startProcess();
    assert.strictEqual(
      yield* reasonOf(service.rollback),
      "The installed version of T3 Code is running, so nothing was undone.",
    );
    const one = yield* makeBuildFolder("one");
    yield* apply(one);
    fails.window = "The desktop window did not change.";
    yield* apply(yield* makeBuildFolder("two"));
    // The server did change.
    assert.strictEqual((yield* service.status).problem, fails.window);
    delete fails.window;
    log.length = 0;

    yield* service.rollback;
    assert.strictEqual(yield* running, "one");
    yield* service.rollback;
    assert.isNull(yield* running);
    assert.deepStrictEqual(log, [
      "run one",
      "window two -> one",
      "run installed",
      "window one -> installed",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("a build that was allowed and runs or ran before is not asked about again", () =>
  Effect.gen(function* () {
    const { service, apply, running, reasonOf } = yield* startProcess();
    const one = yield* makeBuildFolder("one");
    yield* apply(one);
    assert.strictEqual(yield* reasonOf(service.request(one)), "That build is running already.");
    yield* apply(yield* makeBuildFolder("two"));
    yield* service.request(one);
    assert.strictEqual(yield* running, "one");
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("refuses another change while one is made, and a folder without a build", () =>
  Effect.gen(function* () {
    const { holds, service, running, reasonOf } = yield* startProcess();
    const folder = yield* makeBuildFolder("one");
    assert.strictEqual(
      yield* reasonOf(service.request(`${folder}/none`)),
      `There is no build of T3 Code in ${folder}/none.`,
    );
    const { hash } = yield* service.request(folder);
    const hold = Promise.withResolvers<void>();
    holds.next = hold.promise;
    yield* service.answer({ hash, approve: true });
    const busy = "T3 Code is still busy with the last change. See t3 live status.";
    assert.strictEqual(yield* reasonOf(service.request(folder)), busy);
    assert.strictEqual(yield* reasonOf(service.answer({ hash, approve: true })), busy);
    assert.strictEqual(yield* reasonOf(service.rollback), busy);
    hold.resolve();
    assert.strictEqual(yield* running, "one");
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("a server without a way to swap its code says so", () =>
  Effect.gen(function* () {
    const { service, resume } = yield* LiveBuilds.make({
      trial: () => Effect.die("unused"),
      load: () => Effect.die("unused"),
      showInWindow: () => Effect.die("unused"),
    });
    yield* resume;
    const { reason } = yield* Effect.flip(service.request("/"));
    assert.strictEqual(reason, "This server cannot swap its code while it runs.");
    assert.strictEqual((yield* service.status).finishing, 0);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("the next start goes on with the build, without a trial or a new window", () =>
  Effect.gen(function* () {
    const first = yield* startProcess();
    yield* first.resume;
    assert.deepStrictEqual(first.log, []);
    yield* first.apply(yield* makeBuildFolder("one"));

    // Closed while it started the build: that says nothing against the build.
    const closed = yield* startProcess();
    closed.holds.next = new Promise(() => {});
    yield* closed.resume;
    yield* closed.started;
    yield* closed.stop;

    const second = yield* startProcess();
    yield* second.resume;
    assert.strictEqual(yield* second.running, "one");
    assert.deepStrictEqual(second.log, ["run one"]);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("a build uses the app where it is now, which for an AppImage changes at each start", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const app = fs.readFileString(path.join(yield* LiveBuilds.liveFolder, "installed"));
    const first = yield* startProcess("1.0.0", "file:///tmp/.mount_1/dist/server.mjs");
    yield* first.apply(yield* makeBuildFolder("one"));
    assert.strictEqual(yield* app, "file:///tmp/.mount_1/dist/server.mjs");
    yield* first.stop;

    const second = yield* startProcess("1.0.0", "file:///tmp/.mount_2/dist/server.mjs");
    yield* second.resume;
    assert.strictEqual(yield* second.running, "one");
    assert.strictEqual(yield* app, "file:///tmp/.mount_2/dist/server.mjs");
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("a start leaves out a build that stopped the one before or does not run", () =>
  Effect.gen(function* () {
    const first = yield* startProcess();
    const folder = yield* makeBuildFolder("one");
    yield* first.apply(folder);

    const killed = yield* startProcess();
    killed.holds.next = new Promise(() => {});
    yield* killed.resume;
    yield* killed.started;
    const second = yield* startProcess();
    yield* second.resume;
    const { problem, running } = yield* second.service.status;
    assert.isNull(running);
    assert.match(problem!, /^T3 Code stopped while it started your build/);
    assert.deepStrictEqual(second.log, ["window one -> installed"]);

    yield* second.apply(folder);
    const third = yield* startProcess();
    third.fails.next = "It stopped answering.";
    yield* third.resume;
    assert.isNull(yield* third.running);
    assert.strictEqual((yield* third.service.status).problem, "It stopped answering.");
    const fourth = yield* startProcess();
    yield* fourth.resume;
    assert.deepStrictEqual(fourth.log, []);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("an update of T3 Code leaves the build out", () =>
  Effect.gen(function* () {
    const first = yield* startProcess();
    yield* first.apply(yield* makeBuildFolder("one"));
    const updated = yield* startProcess("1.0.1");
    yield* updated.resume;
    const { problem, running } = yield* updated.service.status;
    assert.isNull(running);
    assert.match(problem!, /^T3 Code was updated/);
    assert.deepStrictEqual(yield* copies, []);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("rolls back while T3 Code does not run", () =>
  Effect.gen(function* () {
    const { message } = yield* Effect.flip(LiveBuilds.rollbackOffline);
    assert.match(message, /nothing was undone/);
    const first = yield* startProcess();
    const one = yield* makeBuildFolder("one");
    yield* first.apply(one);
    yield* first.apply(yield* makeBuildFolder("two"));
    assert.strictEqual((yield* LiveBuilds.rollbackOffline).next?.folder, one);
    const second = yield* startProcess();
    yield* second.resume;
    assert.strictEqual(yield* second.running, "one");
    assert.isNull((yield* LiveBuilds.rollbackOffline).next);
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

const build = { hash: "ab12", folder: "/checkout/dist" };
type Output = Partial<ProcessRunner.ProcessRunOutput>;

/** The real steps, with `answer` in place of the processes they start. */
const makeSteps = (
  answer: (input: ProcessRunner.ProcessRunInput) => Effect.Effect<Output, never>,
  mode: "desktop" | "web" = "desktop",
) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const host = Generation.makeHost(Layer.makeMemoMapUnsafe(), {
      build: asBuild("installed"),
      version: "1.0.0",
      url: "file:///app/dist/server.mjs",
      context: yield* Effect.context(),
      finishing: () => 0,
      oldThreads: () => [],
      onProgress: new Set(),
      next: () => Promise.resolve(),
    });
    return yield* LiveBuilds.makeSteps.pipe(
      Effect.provideService(ServerConfig.ServerConfig, { ...config, mode }),
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: (input) =>
          Effect.map(
            answer(input),
            (output) =>
              ({
                code: ChildProcessSpawner.ExitCode(0),
                stdout: "",
                stderr: "",
                ...output,
              }) as ProcessRunner.ProcessRunOutput,
          ),
      }),
      Effect.provideService(Generation.Host, host),
      Effect.provideService(HostProcess.ExecutablePath, "/node"),
      Effect.provideService(HostProcess.Environment, {
        PATH: "/bin",
        ANTHROPIC_API_KEY: "secret",
        HOME: "/home/user",
        XDG_RUNTIME_DIR: "/run/user/1",
      }),
    );
  });
const failed = ChildProcessSpawner.ExitCode(1);

it.effect("a trial starts apart from the user's accounts, services and T3 home", () =>
  Effect.gen(function* () {
    const inputs: Array<ProcessRunner.ProcessRunInput> = [];
    const steps = yield* makeSteps((input) =>
      Effect.sync(() => {
        inputs.push(input);
        return {};
      }),
    );
    assert.isUndefined(yield* steps.trial(build));
    const [input] = inputs;
    const home = input!.args.at(-1);
    assert.deepStrictEqual(input!.args.slice(1, -1), [
      "__live-trial",
      yield* LiveBuilds.liveFolder,
      "ab12",
    ]);
    assert.isFalse(input!.extendEnv);
    assert.deepStrictEqual(input!.env, {
      PATH: "/bin",
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TMPDIR: home,
      TEMP: home,
      TMP: home,
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_DISABLE_OPTIONAL_EGRESS: "true",
    });
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("says why a trial failed, stopped or could not start", () =>
  Effect.gen(function* () {
    const problemOf = Effect.fn(function* (output: Effect.Effect<Output, never>) {
      return yield* (yield* makeSteps(() => output)).trial(build);
    });
    assert.strictEqual(
      yield* problemOf(
        Effect.succeed({
          code: failed,
          stdout: `started\n${LiveBuilds.TRIAL_PROBLEM}It has no port.\n`,
        }),
      ),
      "It has no port.",
    );
    assert.strictEqual(
      yield* problemOf(Effect.succeed({ code: failed, stderr: "out of memory\n" })),
      "It stopped. out of memory",
    );
    assert.strictEqual(yield* problemOf(Effect.die(new Error("took too long"))), "took too long");
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);

it.effect("gives the desktop window the client of the build, or its own", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const live = yield* LiveBuilds.liveFolder;
    const client = path.join(live, "ab12", "client");
    const calls: Array<ReadonlyArray<string>> = [];
    const answer = (input: ProcessRunner.ProcessRunInput) =>
      Effect.sync(() => {
        calls.push(input.args);
        return {};
      });
    const steps = yield* makeSteps(answer);
    const command = path.join(live, "ab12", "install-client-patch.mjs");
    // A build of the server alone leaves the window as it is.
    assert.isNull(yield* steps.showInWindow(build, null));
    yield* fs.makeDirectory(client, { recursive: true });
    yield* fs.writeFileString(path.join(client, "index.html"), "");
    assert.isNull(yield* steps.showInWindow(build, null));
    assert.isNull(yield* steps.showInWindow(null, build));
    assert.isNull(yield* (yield* makeSteps(answer, "web")).showInWindow(build, null));
    assert.deepStrictEqual(calls, [
      [command, "1.0.0", client],
      [command, "1.0.0", "bundled"],
    ]);

    const broken = yield* makeSteps(() =>
      Effect.succeed({ code: failed, stderr: "Incomplete client build\n" }),
    );
    assert.strictEqual(
      yield* broken.showInWindow(build, null),
      "The desktop window did not change. Incomplete client build",
    );
    const missing = yield* makeSteps(() => Effect.die(new Error("not found")));
    assert.strictEqual(
      yield* missing.showInWindow(build, null),
      "The desktop window did not change. not found",
    );
  }).pipe(Effect.scoped, Effect.provide(layerHome)),
);
