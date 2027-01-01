import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { fakeRunner, type Call } from "../coordinator/cloud/CloudDriver.testkit.ts";
import { makeRunTurnWith } from "./codexCloudExec.ts";

it.effect(
  "isolates the selected origin, cleans up after failure and resumes without re-routing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      let lookups = 0;
      const run = yield* makeRunTurnWith((home, id) => {
        assert.equal(home, "/managed");
        assert.equal(id, "saved");
        lookups++;
        return Effect.succeed("org/project");
      });
      const calls: Call[] = [];
      const runner = fakeRunner([[["codex"], { code: 1, stderr: "failed" }]], calls);
      const input = {
        launch: { binary: "codex", env: { CODEX_HOME: "/managed" } },
        cwd: "/parent",
        prompt: "hello",
        environment: "saved",
        model: "small",
        onEvent: () => {},
      };
      const result = yield* run(
        {
          run: (args) =>
            Effect.gen(function* () {
              const config = yield* fs
                .readFileString(path.join(args.cwd!, ".git", "config"))
                .pipe(Effect.orDie);
              assert.include(config, "https://github.com/org/project.git");
              return yield* runner.run(args);
            }),
        },
        input,
      );
      assert.equal(result.code, 1);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0]!.args, ["exec", "--cloud", "--json", "-m", "small", "-"]);
      assert.match(calls[0]!.stdin!, /^hello\n\n.*apply_patch/);
      assert.isFalse(yield* fs.exists(calls[0]!.cwd!));
      yield* run(runner, { ...input, resume: "thread" });
      assert.equal(lookups, 1);
      assert.equal(calls[1]!.cwd, "/parent");
      assert.equal(calls[1]!.stdin, calls[0]!.stdin);
      assert.deepEqual(calls[1]!.args, ["exec", "--cloud", "--json", "resume", "thread", "-"]);
    }).pipe(Effect.provide(NodeServices.layer)),
);
