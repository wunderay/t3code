import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import * as Command from "effect/cli/Command";

import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { follow, liveCommand } from "./live.ts";

const build = { hash: "0123456789abcdef", folder: "/checkout/dist" };
const name = "build 0123456789ab from /checkout/dist";
const idle: LiveBuildStatus = { running: null, change: null, problem: null, finishing: 0 };

const layerCli = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

const captured = Effect.gen(function* () {
  const lines: Array<string> = [];
  const console = yield* Console.Console;
  return {
    lines,
    capture: Effect.provideService(Console.Console, {
      ...console,
      log: (line: string) => void lines.push(line),
    }),
  };
});

it.effect("prints each step of a change once, and how it ended", () =>
  Effect.gen(function* () {
    const { lines, capture } = yield* captured;
    const steps: Array<LiveBuildStatus> = [
      { ...idle, change: { build, step: "approval" } },
      { ...idle, change: { build, step: "approval" } },
      { ...idle, change: { build, step: "trial" } },
      { ...idle, change: { build, step: "handover" } },
      { ...idle, running: build, finishing: 1 },
    ];
    const fiber = yield* Effect.forkChild(follow(Effect.sync(() => steps.shift()!)).pipe(capture));
    yield* TestClock.adjust("1 minute");
    yield* Fiber.join(fiber);
    const installed = "T3 Code runs the installed version.";
    assert.deepStrictEqual(lines, [
      `${installed}\nWaiting for you to allow ${name} in the T3 Code app.`,
      `${installed}\nTrying ${name} apart from your work.`,
      `${installed}\nHanding over to ${name}.`,
      `T3 Code runs ${name}.\nWhat was running before still finishes the work it began.`,
    ]);
  }),
);

it.effect("fails with why a change did not happen", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      follow(Effect.succeed({ ...idle, problem: "You did not allow the build." })),
    );
    assert.match(String(error.message), /You did not allow the build\./);
  }),
);

it.effect("without a running server, only a rollback has something to do", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-live-" });
    const run = (...args: ReadonlyArray<string>) =>
      Command.runWith(liveCommand, { version: "0.0.0" })([...args, "--base-dir", home]);
    for (const args of [["status"], ["apply", home]]) {
      const error = yield* Effect.flip(run(...args));
      assert.match(String(error), /T3 Code is not running\. Start it first\./);
    }
    assert.match(String(yield* Effect.flip(run("rollback"))), /nothing was undone/);

    yield* fs.makeDirectory(`${home}/userdata/live`, { recursive: true });
    yield* fs.writeFileString(
      `${home}/userdata/live/builds.json`,
      `{"version":"1.0.0","starting":true,"applied":[${JSON.stringify(build)}]}`,
    );
    const { lines, capture } = yield* captured;
    yield* run("rollback").pipe(capture);
    assert.deepStrictEqual(lines, ["T3 Code will start with the installed version."]);

    // The window has the client of a build, and the one to go back to misses its files.
    const live = `${home}/userdata/live`;
    yield* fs.makeDirectory(`${live}/${build.hash}/client`, { recursive: true });
    yield* fs.writeFileString(`${live}/${build.hash}/client/index.html`, "");
    const builds = JSON.stringify([build, { hash: "two", folder: "/two" }]);
    yield* fs.writeFileString(
      `${live}/builds.json`,
      `{"version":"1.0.0","starting":false,"applied":${builds}}`,
    );
    const root = `${home}/.config/t3code-v2/repairs/clients/1.0.0`;
    yield* fs.makeDirectory(root, { recursive: true });
    yield* fs.writeFileString(`${root}/source`, `${yield* fs.realPath(live)}/two/client`);
    const rollback = run("rollback").pipe(
      capture,
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ HOME: home }),
      ),
    );
    const error = yield* Effect.flip(rollback);
    assert.include(
      String(error),
      `T3 Code will start with ${name}.\nThe desktop window did not change. Incomplete client build`,
    );
    assert.include(
      yield* fs.readFileString(`${live}/builds.json`),
      `"applied":[${JSON.stringify(build)}]`,
    );
    yield* rollback;
    assert.strictEqual(yield* fs.readFileString(`${root}/current`), "bundled");

    // One that stopped before it changed the window is finished by the next.
    yield* fs.writeFileString(`${root}/source`, `${yield* fs.realPath(live)}/two/client`);
    yield* fs.writeFileString(`${root}/current`, "build-two");
    yield* rollback;
    assert.strictEqual(yield* fs.readFileString(`${root}/current`), "bundled");
    assert.include(String(yield* Effect.flip(rollback)), "nothing was undone");
  }).pipe(Effect.scoped, Effect.provide(layerCli)),
);

it.effect("signs in once while it waits for an answer, and again if the server is lost", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-live-" });
    yield* persistServerRuntimeState({
      path: `${home}/userdata/server-runtime.json`,
      state: yield* makePersistedServerRuntimeState({
        config: { host: undefined, devUrl: undefined },
        port: 3773,
      }),
    });
    const signIns = new Set<string | null>();
    let polls = 0;
    let lostPoll = 0;
    const fetch: typeof globalThis.fetch = (input, init) => {
      if (!String(input).endsWith("/api/live")) return Promise.resolve(Response.json(build));
      signIns.add(new Headers(init?.headers).get("authorization"));
      if (++polls === lostPoll) return Promise.reject(new TypeError("The connection was lost."));
      return Promise.resolve(
        Response.json(
          polls < 5
            ? { ...idle, change: { build, step: "approval" } }
            : { ...idle, running: build },
        ),
      );
    };
    const clock = yield* Clock.Clock;
    const { lines, capture } = yield* captured;
    const apply = Command.runWith(liveCommand, { version: "0.0.0" })([
      "apply",
      home,
      "--base-dir",
      home,
    ]).pipe(
      capture,
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.provideService(Clock.Clock, {
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
        currentTimeMillis: clock.currentTimeMillis,
        currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
        currentTimeNanos: clock.currentTimeNanos,
        monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        // Only the wait between two polls ends at once.
        sleep: (duration) =>
          Duration.toSeconds(duration) === 3 ? Effect.void : clock.sleep(duration),
      }),
    );
    yield* apply;
    assert.strictEqual(polls, 5);
    assert.lengthOf(signIns, 1);
    assert.strictEqual(lines.at(-1), `T3 Code runs ${name}.`);

    signIns.clear();
    polls = 0;
    lostPoll = 2;
    yield* apply;
    assert.strictEqual(polls, 5);
    assert.lengthOf(signIns, 2);
  }).pipe(Effect.scoped, Effect.provide(layerCli)),
);
