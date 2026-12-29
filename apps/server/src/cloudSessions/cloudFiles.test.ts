import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- build descriptors as a cloud agent would.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import { attach, copyInputs, fileContent, receive } from "./cloudFiles.ts";

const route = {
  folder: "",
  repository: "owner/repo",
  branch: "main",
  base: "1".repeat(40),
  resultBranch: "t3/offload/example",
  reason: "cpu" as const,
};
const thread = ThreadId.make("thread:delegated-task:cloud-worker");
const runner: ProcessRunner.ProcessRunner["Service"] = {
  run: () => Effect.die("unexpected transfer"),
};
const greeting = {
  name: "résumé.txt",
  bytes: 5,
  base64: "aGVsbG8=",
  sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
};
const output = (stdout: string, code = 0) => ({
  stdout,
  stderr: "",
  code: code as ProcessRunner.ProcessRunOutput["code"],
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});
const marker = (file: object) => "T3_FILE " + JSON.stringify(file);

it("returns exact readable receipts and keeps binary, forced and paged reads byte-safe", () => {
  const text = "résumé\t完了\r\n" + greeting.sha256;
  const data = Buffer.from(text);
  assert.deepEqual(fileContent(data, data.length), { text });
  const binary = { base64: data.toString("base64") };
  assert.deepEqual(fileContent(data, data.length, true), binary);
  assert.deepEqual(fileContent(data, data.length + 1), binary);
  for (const bytes of [Buffer.from([0xff]), Buffer.from("a\0b")]) {
    assert.deepEqual(fileContent(bytes), { base64: bytes.toString("base64") });
  }
});

it.effect("round trips a checked result, giving only selected parent files stable child ids", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const parent = ThreadId.make("parent");
    const result = yield* receive(fs, runner, dir, route, parent, "Ready\n" + marker(greeting));
    assert.equal(result.attachments.length, 1);
    assert.include(result.text, "Ready\nAttached résumé.txt");
    assert.notInclude(result.text, greeting.base64);
    const input = result.attachments[0]!;
    const copy = copyInputs(fs, dir, thread, [input.id, input.id], result.attachments);
    const copies = yield* copy;
    assert.equal(copies.length, 1);
    assert.notEqual(copies[0]!.id, input.id);
    assert.deepEqual(yield* copy, copies);
    assert.isTrue(yield* Effect.isFailure(copyInputs(fs, dir, thread, [input.id], [])));
    const body = yield* attach(fs, runner, dir, dir, route, { text: "Check", attachments: copies });
    const { base64: _, ...facts } = greeting;
    assert.deepEqual(JSON.parse(body.split("\n").at(-1)!), [{ ...facts, text: "hello" }]);
    const file = resolveAttachmentPath({ attachmentsDir: dir, attachment: copies[0]! })!;
    assert.equal(yield* fs.readFileString(file), "hello");
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect("sends each file in its compact form and reads the same form back exactly", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const log = Array.from({ length: 4000 }, (_, i) => `step ${i % 9} passed\r\n`).join("");
    for (const [form, name, data, limit] of [
      ["text", "notes.md", Buffer.from('# Zoë\r\n\t"quoted" \\ path\n'), 900],
      ["base64", "all.bin", Buffer.from(Array.from({ length: 256 }, (_, i) => i)), 1000],
      ["base64", "bom.csv", Buffer.from("\uFEFFa,b\n"), 900],
      ["gzip", "run.log", Buffer.from(log), 2000],
    ] as const) {
      const attachment = {
        type: "file" as const,
        id: `cloud-worker-00000000-0000-4000-8000-000000000000-${name.split(".")[1]}`,
        name,
        mimeType: "application/octet-stream",
        sizeBytes: data.length,
      };
      yield* fs.writeFile(resolveAttachmentPath({ attachmentsDir: dir, attachment })!, data);
      const message = { text: "Check", attachments: [attachment] };
      const body = yield* attach(fs, runner, dir, dir, route, message);
      const [sent] = JSON.parse(body.split("\n").at(-1)!);
      assert.property(sent, form);
      assert.isBelow(body.length, limit);
      const back = yield* receive(fs, runner, dir, route, thread, marker(sent));
      const path = resolveAttachmentPath({
        attachmentsDir: dir,
        attachment: back.attachments[0]!,
      })!;
      assert.deepEqual(Buffer.from(yield* fs.readFile(path)), data);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.live("uploads identical files once for every session, also when two sessions race", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const real = yield* ProcessRunner.ProcessRunner;
    const dir = yield* fs.makeTempDirectoryScoped();
    const git = (...args: string[]) => real.run({ command: "git", args, cwd: dir });
    yield* git("init", "--bare", "remote.git");
    yield* git("init", "work");
    const cwd = dir + "/work";
    yield* git("-C", cwd, "remote", "add", "origin", dir + "/remote.git");
    let pushes = 0;
    let raced = false;
    const github: ProcessRunner.ProcessRunner["Service"] = {
      run: (input) =>
        Effect.suspend(() => {
          const verb = input.args[0];
          if (input.command === "gh") return Effect.succeed(output("true\n"));
          if (verb === "remote")
            return Effect.succeed(output("https://github.com/owner/repo.git\n"));
          if (raced && verb === "ls-remote" && pushes === 1) return Effect.succeed(output(""));
          if (verb === "push" && ++pushes > 1) return Effect.succeed(output("", 1));
          return real.run(input);
        }),
    };
    const data = NodeCrypto.randomBytes(40_000);
    const attachment = {
      type: "file" as const,
      id: "cloud-worker-00000000-0000-4000-8000-000000000000-bin",
      name: "data.bin",
      mimeType: "application/octet-stream",
      sizeBytes: data.length,
    };
    yield* fs.writeFile(resolveAttachmentPath({ attachmentsDir: dir, attachment })!, data);
    const send = (resultBranch: string) =>
      attach(
        fs,
        github,
        dir,
        cwd,
        { ...route, resultBranch },
        { text: "Check", attachments: [attachment] },
      );
    const first = yield* send("t3/offload/one");
    assert.equal(yield* send("t3/offload/two"), first);
    assert.equal(pushes, 1);
    raced = true;
    assert.equal(yield* send("t3/offload/three"), first);
    assert.equal(pushes, 2);
    const [sent] = JSON.parse(first.split("\n").at(-1)!);
    const refs = yield* git(
      "-C",
      "remote.git",
      "for-each-ref",
      "--format=%(refname) %(objectname)",
    );
    assert.equal(refs.stdout.trim(), `${sent.ref} ${sent.commit}`);
    const blob = yield* git("-C", "remote.git", "rev-parse", `${sent.commit}:${sent.path}`);
    assert.equal(sent.blob, blob.stdout.trim());
    const local = yield* git("hash-object", "--no-filters", "--", attachment.id + ".bin");
    assert.equal(blob.stdout, local.stdout);
  }).pipe(
    Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.scoped,
  ),
);
it.effect("refuses corrupt, oversized and path-like descriptors before network or write", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const bomb = NodeZlib.gzipSync(Buffer.alloc(2 * 1024 * 1024));
    for (const entry of [
      { ...greeting, bytes: 6 },
      { ...greeting, sha256: "0".repeat(64) },
      { ...greeting, name: "../result" },
      { ...greeting, name: "..\\escape" },
      { ...greeting, base64: "aGVsbG8=!" },
      { ...greeting, bytes: 13 * 1024 },
      { ...greeting, text: "hellO" },
      { ...greeting, gzip: "aGVsbG8=" },
      { ...greeting, gzip: bomb.toString("base64") },
      { ...greeting, bytes: 2 * 1024 * 1024, gzip: bomb.toString("base64") },
      { ...greeting, base64: undefined, commit: "b".repeat(40), path: "../outside" },
    ]) {
      assert.isTrue(
        yield* Effect.isFailure(receive(fs, runner, dir, route, thread, marker(entry))),
      );
    }
    assert.deepEqual(yield* fs.readDirectory(dir), []);
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect("reads a pinned GitHub blob as base64 across CLI chunks, only once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const sha = "d".repeat(40);
    const commit = "f".repeat(40);
    let calls = 0;
    const github: ProcessRunner.ProcessRunner["Service"] = {
      run: ({ args, command, onStdoutChunk }) =>
        Effect.sync(() => {
          calls += 1;
          assert.equal(command, "gh");
          if (onStdoutChunk) {
            assert.include(args, "repos/owner/repo/git/blobs/" + sha);
            onStdoutChunk(Buffer.from("aGVs"));
            onStdoutChunk(Buffer.from("bG8=\r\n"));
          } else assert.include(args, `e=${commit}:public/a b.txt`);
          return output("5\t" + sha);
        }),
    };
    const text = marker({ ...greeting, base64: undefined, commit, path: "public/a b.txt" });
    const result = yield* receive(fs, github, dir, route, thread, text);
    assert.equal(calls, 2);
    assert.deepEqual(yield* receive(fs, github, dir, route, thread, text), result);
    assert.equal(calls, 2);
    const path = resolveAttachmentPath({
      attachmentsDir: dir,
      attachment: result.attachments[0]!,
    })!;
    assert.equal(yield* fs.readFileString(path), "hello");
  }).pipe(Effect.provide(NodeServices.layer)),
);
