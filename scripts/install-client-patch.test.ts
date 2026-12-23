import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import { command } from "./install-client-patch.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const dist = path.join(home, "dist");
  yield* fs.makeDirectory(path.join(dist, "assets"), { recursive: true });
  yield* fs.writeFileString(
    path.join(dist, "index.html"),
    '<script type="module" src="/assets/main.js"></script>',
  );
  return {
    fs,
    path,
    dist,
    root: path.join(home, ".config/t3code-v2/repairs/clients/1.2.3"),
    install: (client: string) =>
      Command.runWith(command, { version: "0.0.0" })(["1.2.3", client]).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ HOME: home }),
        ),
      ),
  };
});

it.layer(NodeServices.layer)("install-client-patch", (it) => {
  it.effect("stages a complete build where the desktop app looks for it, and reverts", () =>
    Effect.gen(function* () {
      const { fs, path, dist, root, install } = yield* setup;
      yield* fs.writeFileString(path.join(dist, "assets/main.js"), "entry");
      yield* install(dist);
      const build = yield* fs.readFileString(path.join(root, "current"));
      assert.equal(yield* fs.readFileString(path.join(root, build, "assets/main.js")), "entry");
      yield* install("bundled");
      assert.equal(yield* fs.readFileString(path.join(root, "current")), "bundled");
      yield* fs.writeFileString(`${root}.json`, "{}");
      yield* install(dist);
      assert.isTrue(yield* fs.exists(`${root}.json`));
      yield* install("bundled");
      assert.isFalse(yield* fs.exists(`${root}.json`));
    }),
  );

  it.effect("refuses a build with a missing file and keeps the current one", () =>
    Effect.gen(function* () {
      const { fs, path, dist, root, install } = yield* setup;
      assert.equal(yield* install(dist).pipe(Effect.flip), "Incomplete client build");
      assert.isFalse(yield* fs.exists(path.join(root, "current")));
    }),
  );
});
