// oxlint-disable effecttsgo/node-builtin-import -- stands in for a path whose open never answers.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { LINKED_FILES_CLOUD_MAX_BYTES } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as LinkedFiles from "./linkedFiles.ts";

it.effect("keeps the original Claude prompt when Windows cannot launch with linked text", () =>
  Effect.gen(function* () {
    const command = ["C:\\Program Files\\Claude\\claude.exe", "--cloud"];
    const own = "a".repeat(20_000);
    const launch = (extra: string, platform: NodeJS.Platform = "win32") =>
      LinkedFiles.claudeLaunchPrompt(command, own + extra, own).pipe(
        Effect.provideService(HostProcess.Platform, platform),
      );
    assert.equal(yield* launch("names"), own + "names");
    assert.equal(yield* launch("r".repeat(16_000)), own);
    assert.equal(yield* launch('"'.repeat(7_000)), own);
    assert.equal(yield* launch("r".repeat(16_000), "linux"), own + "r".repeat(16_000));
  }),
);

it.effect("tells a cloud thread only of shared files, up to the cap, and never a path", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "linked-files-" });
    const file = (name: string, shareWithCloud: boolean, text?: string) => {
      const at = path.join(folder, `${name}.txt`);
      const entry = { label: name, path: at, shareWithCloud };
      return text === undefined
        ? Effect.succeed(entry)
        : fs.writeFileString(at, text).pipe(Effect.as(entry));
    };
    const shared = yield* file("names", true, "Marlowe = reviewer");
    const secret = yield* file("private", false, "x".repeat(20_000));
    const large = yield* file("large", true, "y".repeat(16_000));
    const files = [
      shared,
      secret,
      large,
      yield* file("gone", true),
      { label: "folder", path: folder, shareWithCloud: true },
      { label: "relative", path: "names.txt", shareWithCloud: true },
    ];
    assert.deepEqual(
      (yield* LinkedFiles.inspect(files)).map(({ label, state }) => [label, state]),
      [
        ["names", "ready"],
        ["private", "ready"],
        ["large", "tooLarge"],
        ["gone", "unreadable"],
        ["folder", "unreadable"],
        ["relative", "unreadable"],
      ],
    );
    const sent = yield* LinkedFiles.cloudText(files);
    assert.include(sent?.text, "Marlowe = reviewer");
    assert.include(sent?.text, '"large" is too large to include');
    for (const hidden of ["private", "xxx", "yyy", "gone", path.basename(folder)]) {
      assert.notInclude(sent?.text, hidden);
    }
    assert.isUndefined(yield* LinkedFiles.cloudText([secret]));

    yield* fs.writeFileString(shared.path, "Marlowe = builder");
    assert.notEqual((yield* LinkedFiles.cloudText(files))?.digest, sent?.digest);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

/** Three shared files that are inspected and only then changed, as another program may. */
const inspected = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "linked-files-" });
  const paths = ["first", "second", "third"].map((name) => path.join(folder, name));
  yield* Effect.forEach(paths, (at) => fs.writeFileString(at, `text of ${path.basename(at)}`));
  const files = yield* LinkedFiles.inspect(
    paths.map((at) => ({ label: path.basename(at), path: at, shareWithCloud: true })),
  );
  assert.deepEqual(
    files.map(({ state }) => state),
    ["ready", "ready", "ready"],
  );
  return { fs, folder, files, paths: paths as [string, string, string] };
});

it.effect("holds the byte limit over what it reads, not what it inspected", () =>
  Effect.gen(function* () {
    const { fs, files, paths } = yield* inspected;
    const [first, second, third] = paths;
    yield* fs.writeFileString(first, "g".repeat(5_000_000));
    yield* fs.writeFileString(second, "s".repeat(LINKED_FILES_CLOUD_MAX_BYTES - 1));
    yield* fs.writeFileString(third, "tt");
    const grown = (yield* LinkedFiles.textOfInspected(files))!.text;
    assert.include(grown, '"first" is too large to include');
    assert.include(grown, '"third" is too large to include');
    assert.notInclude(grown, "gg");
    assert.isBelow(Buffer.byteLength(grown), LINKED_FILES_CLOUD_MAX_BYTES + 1_000);
    yield* fs.writeFileString(third, "t");
    assert.include((yield* LinkedFiles.textOfInspected(files))?.text, ">\nt\n<");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "sends nothing of a file that took an inspected one's place, nor of one without text",
  () =>
    Effect.gen(function* () {
      const { fs, folder, files, paths } = yield* inspected;
      const [first, second, third] = paths;
      yield* fs.writeFileString(`${first}-other`, "never shared");
      yield* fs.rename(`${first}-other`, first);
      yield* fs.remove(second);
      yield* fs.makeDirectory(second);
      const sent = (yield* LinkedFiles.textOfInspected(files))!.text;
      assert.include(sent, "text of third");
      for (const hidden of ["never shared", "first", "second", folder]) {
        assert.notInclude(sent, hidden);
      }
      yield* fs.writeFile(third, new Uint8Array([65, 0, 66]));
      assert.isUndefined(yield* LinkedFiles.textOfInspected(files));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("gives up on a file whose open never answers", () =>
  Effect.gen(function* () {
    const { files } = yield* inspected;
    const open = NodeFS.promises.open;
    const replaceOpen = (next: typeof open) =>
      Effect.sync(() => {
        NodeFS.promises.open = next;
        NodeModule.syncBuiltinESMExports();
      });
    yield* Effect.acquireRelease(
      replaceOpen(((at, ...rest) =>
        at === files[0]!.path ? new Promise(() => {}) : open(at, ...rest)) as typeof open),
      () => replaceOpen(open),
    );
    const reading = yield* LinkedFiles.textOfInspected(files.slice(0, 1)).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    assert.isUndefined(reading.pollUnsafe());
    yield* TestClock.adjust("1 second");
    assert.isUndefined(yield* Fiber.join(reading));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
