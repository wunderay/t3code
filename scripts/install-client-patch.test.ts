import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Command from "effect/cli/Command";

import { encodeTrust, hashClientBuild, liveClient } from "../apps/desktop/src/window/liveClient.ts";
import { command, rollBackWindow } from "./install-client-patch.ts";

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
  const inHome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ HOME: home }),
      ),
    );
  const root = path.join(home, ".config/t3code-v2/repairs/clients/1.2.3");
  return {
    fs,
    path,
    home,
    dist,
    root,
    current: fs.readFileString(path.join(root, "current")),
    install: (client: string, version = "1.2.3") =>
      inHome(Command.runWith(command, { version: "0.0.0" })([version, client])),
    rollBack: (live: string, client: string) => inHome(rollBackWindow("1.2.3", live, client)),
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

  it.effect("keeps only the builds an open window may show", () =>
    Effect.gen(function* () {
      const { fs, path, dist, root, current, install } = yield* setup;
      yield* fs.writeFileString(path.join(dist, "assets/main.js"), "entry");
      for (const version of ["1.2.2", "1.2.10", "1.2.3"]) yield* install(dist, version);
      const proven = yield* current;
      yield* fs.writeFileString(
        `${root}.json`,
        encodeTrust({ approved: [], proven: { build: proven, hash: "" } }),
      );
      for (let times = 0; times < 3; times++) yield* install(dist);
      const before = yield* current;
      const entries = fs.readDirectory(root);
      const remove: typeof fs.remove = (file, options) =>
        file.includes("build-") ? fs.remove(path.join(file, "in use")) : fs.remove(file, options);
      yield* install(dist).pipe(Effect.provideService(FileSystem.FileSystem, { ...fs, remove }));
      assert.notEqual(yield* current, before);
      assert.include(yield* entries, before);
      const last = yield* current;
      yield* install(dist);
      assert.sameMembers(yield* entries, [proven, last, yield* current, "current", "source"]);
      assert.isTrue(yield* fs.exists(path.join(root, "../1.2.2")));
      yield* install("bundled");
      assert.sameMembers(yield* fs.readDirectory(path.dirname(root)), ["1.2.3", "1.2.10"]);
    }),
  );

  it.effect("rolls the closed app back to the client of the build before, then to its own", () =>
    Effect.gen(function* () {
      const { fs, path, home, dist, root, current, install, rollBack } = yield* setup;
      const live = path.join(home, "live");
      const clientOf = (build: string) => path.join(live, build, "client");
      const approved: Array<string> = [];
      for (const build of ["one", "two"]) {
        yield* fs.makeDirectory(path.dirname(clientOf(build)), { recursive: true });
        yield* fs.writeFileString(path.join(dist, "assets/main.js"), build);
        yield* fs.copy(dist, clientOf(build));
        approved.push((yield* hashClientBuild(clientOf(build)))!);
      }
      /** The entry the window opens with. */
      const opened = Effect.gen(function* () {
        const files = new Map<string, string>();
        const hashes = new Map<string, string | undefined>();
        const clients = path.dirname(root);
        for (const name of yield* fs.readDirectory(clients, { recursive: true })) {
          const file = path.join(clients, name);
          if ((yield* fs.stat(file)).type === "File") {
            files.set(file, yield* fs.readFileString(file));
          } else hashes.set(file, yield* hashClientBuild(file));
        }
        const client = liveClient();
        yield* Effect.promise(() =>
          client.open({
            root,
            read: async (file) => files.get(path.normalize(file)),
            write: async (file, text) => void files.set(path.normalize(file), text),
            hash: async (directory) => hashes.get(path.normalize(directory)),
            overridden: () => false,
          }),
        );
        const directory = client.directory();
        return directory && files.get(path.join(directory, "assets/main.js"));
      });

      yield* rollBack(live, clientOf("one"));
      assert.isFalse(yield* fs.exists(root));

      yield* install(clientOf("two"));
      const proven = { build: yield* current, hash: approved[1]! };
      yield* fs.writeFileString(`${root}.json`, encodeTrust({ approved, proven }));
      const otherHome = path.join(home, "other");
      yield* fs.makeDirectory(otherHome);
      yield* rollBack(otherHome, "bundled");
      assert.equal(yield* opened, "two");

      yield* rollBack(live, clientOf("one"));
      assert.equal(yield* opened, "one");
      yield* rollBack(live, "bundled");
      assert.isUndefined(yield* opened);
      assert.equal(yield* current, "bundled");

      // Going back in the app itself, which leaves `source`.
      yield* install(clientOf("two"));
      yield* fs.writeFileString(path.join(root, "current"), "bundled");
      assert.isFalse(yield* rollBack(live, clientOf("one")));
      assert.equal(yield* current, "bundled");
    }),
  );

  it.effect("opens its own client when you never allowed the one it goes back to", () =>
    Effect.gen(function* () {
      const { fs, path, dist, root, install, rollBack } = yield* setup;
      yield* fs.writeFileString(path.join(dist, "assets/main.js"), "entry");
      yield* install(dist);
      yield* rollBack(path.dirname(dist), dist);
      assert.equal(yield* fs.readFileString(`${root}.json`), encodeTrust({ approved: [] }));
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
