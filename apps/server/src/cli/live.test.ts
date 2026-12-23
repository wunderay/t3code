import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { LiveBuildStatus } from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import { Command } from "effect/cli";

import { follow, liveCommand } from "./live.ts";

const build = { hash: "0123456789abcdef", folder: "/checkout/dist" };
const name = "build 0123456789ab from /checkout/dist";
const idle: LiveBuildStatus = { running: null, change: null, problem: null, finishing: 0 };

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
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, FetchHttpClient.layer),
    ),
  ),
);
