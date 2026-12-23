import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { hashClientBuild } from "../../../desktop/src/window/liveClient.ts";
import { attempt, clientOf, copyBuild, loadModule } from "./load.ts";

/** Folders for a build and its copies, and a `write` that makes a file's folder too. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-load-" }));
  const at = (name: string) => path.join(root, name);
  const write = Effect.fn(function* (name: string, content: string) {
    yield* fs.makeDirectory(path.dirname(at(name)), { recursive: true });
    yield* fs.writeFileString(at(name), content);
  });
  yield* fs.makeDirectory(at("live"));
  yield* write("dist/live-build.mjs", "export const name = 'build';");
  yield* write("dist/client/index.html", "<html>");
  const copy = attempt(() => copyBuild(at("dist"), at("live")));
  return { fs, at, write, copy };
});

it.effect("copies a build under a hash of its files, without the source maps", () =>
  Effect.gen(function* () {
    const { fs, at, write, copy } = yield* setup;
    yield* write("dist/live-build.mjs.map", "{}");
    const { hash } = yield* copy;
    assert.deepStrictEqual((yield* fs.readDirectory(at(`live/${hash}`))).toSorted(), [
      "client",
      "live-build.mjs",
    ]);
    assert.strictEqual(clientOf(at("live"), hash), at(`live/${hash}/client`));

    // Again: the copy that may be running stays, and nothing else.
    yield* write("dist/live-build.mjs.map", "{ }");
    assert.strictEqual((yield* copy).hash, hash);
    assert.deepStrictEqual(yield* fs.readDirectory(at("live")), [hash]);

    yield* fs.rename(at("dist/client/index.html"), at("dist/client/index.htm"));
    const { hash: renamed } = yield* copy;
    assert.notStrictEqual(renamed, hash);
    assert.isUndefined(clientOf(at("live"), renamed));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("names a build and its web client by the hashes the desktop app takes of them", () =>
  Effect.gen(function* () {
    const { fs, at, write, copy } = yield* setup;
    // Sorts between `client/assets` and its files, where only one of the two would put it.
    yield* write("dist/client/assets-more/a.js", "more");
    yield* write("dist/client/assets/a.js", "asset");
    const { hash, clientHash } = yield* copy;
    assert.isDefined(clientHash);
    assert.strictEqual(clientHash, yield* hashClientBuild(at(`live/${hash}/client`)));
    assert.strictEqual(hash, yield* hashClientBuild(at(`live/${hash}`)));
    yield* fs.remove(at("dist/client"), { recursive: true });
    assert.isUndefined((yield* copy).clientHash);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("refuses a folder without a build, and links in one", () =>
  Effect.gen(function* () {
    const { fs, at, write, copy } = yield* setup;
    yield* write("outside.mjs", "");
    yield* fs.symlink(at("outside.mjs"), at("dist/linked.mjs"));
    assert.strictEqual((yield* Effect.flip(copy)).reason, "linked.mjs is not a file. Build again.");
    yield* fs.remove(at("dist/linked.mjs"));
    yield* fs.remove(at("dist/live-build.mjs"));
    assert.strictEqual(
      (yield* Effect.flip(copy)).reason,
      `There is no build of T3 Code in ${at("dist")}.`,
    );
    assert.deepStrictEqual(yield* fs.readDirectory(at("live")), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not load a copy that changed after it was allowed", () =>
  Effect.gen(function* () {
    const { at, write, copy } = yield* setup;
    const { hash } = yield* copy;
    yield* write(`live/${hash}/more.mjs`, "");
    const { reason } = yield* Effect.flip(
      attempt(() => loadModule(at("live"), hash, "file:///app/dist/server.mjs")),
    );
    assert.strictEqual(reason, "Its files have changed. Apply the build again.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a build, and the processes it starts, use the installed app's packages", () =>
  Effect.gen(function* () {
    const { at, write, copy } = yield* setup;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const node = yield* HostProcess.ExecutablePath;
    const url = (name: string) => path.toFileUrl(at(name)).pipe(Effect.map(({ href }) => href));
    const source = (name: string) => new URL(name, import.meta.url).href;
    yield* write(
      "app/node_modules/native/package.json",
      `{"exports":{"import":"./i.mjs","require":"./r.cjs"}}`,
    );
    yield* write("app/node_modules/native/i.mjs", "export default 'imported';");
    yield* write("app/node_modules/native/r.cjs", "module.exports = 'required';");
    yield* write(
      "dist/live-build.mjs",
      `import { createRequire } from "node:module";
      import native from "native";
      export const name = native + " " + createRequire(import.meta.url)("native");`,
    );
    const { hash } = yield* copy;
    const app = yield* url("app/dist/server.mjs");
    const run = (code: string) =>
      spawner.string(ChildProcess.make(node, ["--input-type=module", "-e", code]));
    assert.strictEqual(
      yield* run(
        `const { loadModule } = await import(${JSON.stringify(source("./load.ts"))});
        const build = await loadModule(${JSON.stringify(at("live"))}, "${hash}", "${app}");
        process.stdout.write(build.name);`,
      ),
      "imported required",
    );

    // Such a process runs bin.ts, which the build holds in one folder with the rest.
    yield* write("live/installed", app);
    const fs = yield* FileSystem.FileSystem;
    for (const name of ["../bin.ts", "../entrypoint.ts", "./installedApp.ts"]) {
      const file = yield* path.fromFileUrl(new URL(name, import.meta.url));
      const text = yield* fs.readFileString(file);
      yield* write(`live/${hash}/${path.basename(file)}`, text.replaceAll('"./hot/', '"./'));
    }
    yield* write(
      `live/${hash}/binMain.ts`,
      `import { installedUrl } from "./installedApp.ts";
      import { name } from "./live-build.mjs";
      export const runCliCommand = async () => void process.stdout.write(installedUrl() + " " + name);`,
    );
    assert.strictEqual(
      yield* spawner.string(ChildProcess.make(node, [at(`live/${hash}/bin.ts`)])),
      `${app} imported required`,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
