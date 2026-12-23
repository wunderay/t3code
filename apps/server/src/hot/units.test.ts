import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { UNITS } from "./units.ts";

it.live("two real server generations hand over and share only the host units", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { PATH } = yield* HostProcess.Environment;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-generations-" });

    const stdout = yield* spawner.string(
      ChildProcess.make(
        yield* HostProcess.ExecutablePath,
        [
          yield* path.fromFileUrl(
            new URL("../../testkit/ServerGenerationsRunner.ts", import.meta.url),
          ),
          home,
        ],
        // Without the session's own variables: no systemd, telemetry or live T3 home.
        { extendEnv: false, env: { PATH, HOME: home, T3CODE_TELEMETRY_ENABLED: "false" } },
      ),
    );
    const resultLine = stdout.split(/\r?\n/).findLast((line) => line.startsWith("RESULT:"));
    assert.isDefined(resultLine, `Expected a result in stdout:\n${stdout}`);
    const { units, ...observed } = JSON.parse(resultLine.slice("RESULT:".length));

    assert.deepStrictEqual(units, UNITS);
    assert.deepStrictEqual(observed, {
      // The second generation's threads have one more field: its own code records and reads it, and
      // both generations hear about threads the other records. The shell changes both add to are
      // sorted by the code that adds them: only the second leaves a creation out of subagent rows.
      events: {
        heard: ["later", "later"],
        read: ["later", "unknown", "not recorded"],
        inSubagentRow: [true, false],
      },
      firstAlone: { status: 200, homeIsFree: false },
      // Until its shift the second only gets ready; then it does the background work.
      writtenBeforeItsShift: [],
      claimsWork: true,
      // As fast as the first one's, through the first one's database client.
      commitsInOneMessage: true,
      // The first stayed to answer a request that arrived before the handover.
      heldByRequest: true,
      secondAlone: { status: 200, homeIsFree: false, rows: [{ one: 1 }] },
      // Its code answers for the shell the first started, which outlives the first.
      terminal: { firstShowsIt: true, shell: "running" },
      // A transaction in the database both share leaves the second's other databases alone.
      tablesOfOwnDatabase: [],
      closed: { status: "ECONNREFUSED" },
      sentTelemetry: false,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
