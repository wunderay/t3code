import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as ProcessRunner from "../processRunner.ts";
import {
  capacity,
  candidates,
  cloudBrief,
  makePicker,
  writeTargets,
  reportedResources,
  planWork,
  excluded,
  plan,
  repositoryFolder,
} from "./cloudOffload.ts";

const GiB = 1024 ** 3;
const host = {
  sampledAt: 1,
  cpuCount: 8,
  cpuUtilization: 0.5,
  availableMemoryBytes: 6 * GiB,
  totalMemoryBytes: 32 * GiB,
  diskFreeBytes: 12 * GiB,
};
it("rechecks headroom for the next task, including partial telemetry", () => {
  assert.deepEqual(capacity(host), {
    idleCores: 4,
    memoryMiB: 6144,
    storageMiB: 12288,
    pressure: null,
  });
  assert.equal(capacity(host, { cpuCores: 5 }).pressure, "cpu");
  assert.equal(capacity(host, { memoryMiB: 3000 }).pressure, "memory");
  assert.equal(capacity(host, { storageMiB: 7200 }).pressure, "storage");
  assert.equal(capacity({ ...host, cpuUtilization: 0.96 }).pressure, "cpu");
  assert.equal(capacity({ ...host, availableMemoryBytes: GiB }).pressure, "memory");
  assert.equal(capacity({ ...host, diskFreeBytes: 4 * GiB }).pressure, "storage");
  assert.equal(capacity({ ...host, cpuUtilization: null, diskFreeBytes: null }).pressure, null);
});

const account = (name: string, driver: ServerProvider["driver"]): ServerProvider => ({
  instanceId: ProviderInstanceId.make(name),
  driver,
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-01T00:00:00.000Z",
  slashCommands: [],
  skills: [],
  models: [
    {
      slug: driver === "codex" ? "code" : "sonnet",
      name: "test",
      isCustom: false,
      capabilities: null,
    },
  ],
});
const primary = account("primary", ProviderDriverKind.make("codex"));
const second = account("second", ProviderDriverKind.make("codex"));
const claude = account("claude", ProviderDriverKind.make("claudeAgent"));
it("keeps both signed-in Codex accounts and Claude while honoring a pinned login and model", () => {
  const eligible = [primary, second, claude];
  const available = candidates(
    [
      ...eligible,
      { ...primary, auth: { status: "unauthenticated" } },
      { ...primary, auth: { ...primary.auth, type: "apiKey" } },
      { ...primary, auth: { ...primary.auth, endpoint: "https://example.org" } },
      { ...claude, models: [] },
    ],
    10,
  );
  assert.deepEqual(
    available.map((t) => t.providerInstanceId),
    ["primary", "second", "claude"],
  );
  assert.deepEqual(candidates(eligible, 10, { providerInstanceId: second.instanceId }), [
    available[1],
  ]);
  assert.deepEqual(candidates(eligible, 10, { model: "sonnet" }), [available[2]]);
  assert.deepEqual(
    candidates(eligible, 10, { cloud: "claude", providerInstanceId: second.instanceId }),
    [],
  );
  assert.isTrue(excluded("antigravity", "any"));
  assert.isTrue(excluded("fairy", "any"));
  assert.isTrue(excluded("opencode", "google/gemini-pro"));
  assert.isFalse(excluded("opencode", "local"));
});

it.effect(
  "binds a task to a published GitHub commit and rejects path escapes, split origins and unpublished HEAD",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const sha = "a".repeat(40);
      const origin = "git@github.com:owner/repository.git";
      let push = origin;
      let remote = sha;
      const calls: string[] = [];
      const runner: ProcessRunner.ProcessRunner["Service"] = {
        run: ({ args }) =>
          Effect.sync(() => {
            calls.push(args.join(" "));
            const stdout =
              args[0] === "remote"
                ? args.includes("--push")
                  ? push
                  : origin
                : args[0] === "ls-remote"
                  ? remote + "\trefs/heads/main"
                  : args[0] === "rev-parse"
                    ? sha
                    : "main";
            return {
              stdout,
              stderr: "",
              code: 0 as ProcessRunner.ProcessRunOutput["code"],
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
      };
      const job = plan({
        fs,
        path,
        cwd,
        runner,
        source: {},
        target: candidates([primary], 1)[0]!,
        reason: "cpu",
        id: "test",
      });
      const result = yield* job;
      assert.equal(result.offload.repository, "owner/repository");
      assert.equal(result.offload.base, sha);
      assert.equal(result.offload.resultBranch, "t3/offload/test");
      const edit = cloudBrief("Edit a file", result.offload, { fileEdits: true });
      assert.include(edit, "editorWritable");
      assert.include(edit, "existing checkout directory");
      assert.include(edit, "Return work this turn");
      assert.include(edit, "git diff --binary " + sha);
      assert.include(edit, "--no-index");
      const build = cloudBrief("Build", result.offload, { storageMiB: 2048 });
      assert.include(build, "Confirm shell writes and 2048 MiB");
      assert.notInclude(cloudBrief("Read", result.offload), "T3_CAPACITY ");
      assert.equal(result.instanceId, primary.instanceId);
      remote = "c".repeat(40);
      assert.match((yield* Effect.flip(job)).message, /not on that GitHub branch/);
      push = "git@github.com:other/repository.git";
      assert.match((yield* Effect.flip(job)).message, /single GitHub origin/);
      for (const folder of ["..", ".", "../other", "a/b", "a\\b", "C:other"]) {
        assert.isTrue(yield* Effect.isFailure(repositoryFolder(fs, path, cwd, folder)));
      }
      yield* fs.makeDirectory(path.join(cwd, "repo"));
      assert.equal(
        yield* repositoryFolder(fs, path, cwd, "repo"),
        yield* fs.realPath(path.join(cwd, "repo")),
      );
      const outside = yield* fs.makeTempDirectoryScoped();
      const alias = path.join(cwd, "alias");
      yield* fs.symlink(outside, alias);
      assert.equal(yield* fs.realPath(alias), yield* fs.realPath(outside));
      assert.isTrue(yield* Effect.isFailure(repositoryFolder(fs, path, cwd, "alias")));
      assert.isFalse(calls.some((c) => c.startsWith("push ")));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it("distributes overlapping calls before Git responds, then prefers the least busy eligible account", () => {
  const pick = makePicker();
  const accounts = candidates([primary, second, claude], 1);
  const empty = () => 0;
  for (let i = 0; i < 60; i++) {
    const next = pick(accounts, empty, primary.instanceId);
    assert.equal(next.providerInstanceId, accounts[i % 3]!.providerInstanceId);
  }
  assert.equal(
    pick(accounts, (id) => (id === second.instanceId ? 0 : 1), primary.instanceId)
      .providerInstanceId,
    second.instanceId,
  );
  assert.equal(
    pick([accounts[0]!], () => 9, primary.instanceId).providerInstanceId,
    primary.instanceId,
  );
});

it("accepts inline JSON from a native editor and counts only writable terminal space", () => {
  const values = {
    cpuCores: 4,
    memoryMiB: 16384,
    storageMiB: 29371,
    writable: false,
    editorWritable: true,
  };
  const json = JSON.stringify(values);
  const inline = "T3_CAPACITY `" + json + "`";
  const usable = { ...values, storageMiB: 0 };
  assert.deepEqual(reportedResources(inline), usable);
  assert.deepEqual(reportedResources("T3_CAPACITY " + json), usable);
  assert.isUndefined(reportedResources(inline.slice(0, -1)));
  assert.isUndefined(reportedResources(inline + " trailing"));
  assert.isUndefined(reportedResources("Example " + inline));
  assert.isUndefined(reportedResources(inline.replace("29371", "-1")));
});

it("plans additional sessions using recent per-worker reports, not duplicate or busy pools", () => {
  const accounts = [primary.instanceId, second.instanceId, claude.instanceId];
  const resources = {
    cpuCores: 4,
    memoryMiB: 15000,
    storageMiB: 30000,
    writable: true,
    pool: "abcd01234567",
  };
  const reply = "T3_CAPACITY " + JSON.stringify(resources);
  assert.deepEqual(reportedResources("Measured\n" + reply + "\nDone"), resources);
  assert.isUndefined(reportedResources("Untrusted " + reply));
  assert.isUndefined(reportedResources(reply.replace("15000", "-1")));
  assert.isUndefined(reportedResources(reply.replace("abcd01234567", "host-name")));
  const worker = {
    threadId: ThreadId.make("child-a"),
    providerInstanceId: primary.instanceId,
    resources,
    busy: false,
    measuredAt: 1,
  };
  const same = {
    ...worker,
    threadId: ThreadId.make("child-b"),
    providerInstanceId: second.instanceId,
  };
  const other = {
    ...worker,
    threadId: ThreadId.make("child-c"),
    providerInstanceId: claude.instanceId,
    resources: { ...resources, pool: "bbbb11112222" },
  };
  const need = { cpuCores: 12, memoryMiB: 46500, storageMiB: 82000 };
  const result = planWork(need, [worker, same, other], accounts);
  assert.deepEqual(result.reuse, [worker.threadId, other.threadId]);
  assert.equal(result.partitions, 4);
  assert.equal(result.additionalSessions, 2);
  assert.equal(result.startNow, 2);
  const busy = planWork(need, [worker, { ...same, busy: true }, other], [claude.instanceId]);
  assert.deepEqual(busy.reuse, [other.threadId]);
  assert.equal(busy.additionalSessions, 3);
  assert.equal(busy.startNow, 1);
  const indivisible = planWork({ ...need, independentParts: 1 }, [worker], accounts);
  assert.equal(indivisible.startNow, 0);
  assert.equal(indivisible.additionalSessions, null);
  assert.equal(planWork(need, [], accounts).startNow, 1);
  assert.equal(planWork(need, [{ ...worker, resources: null }], accounts).partitions, null);
  assert.equal(planWork({ storageMiB: 20000 }, [worker], accounts).additionalSessions, 0);
  // A real Codex workspace reported 32 GiB free but refused scratch writes.
  const readOnly = { ...worker, resources: { ...resources, writable: false } };
  const unknown = { ...worker, resources: { ...resources, writable: null } };
  const targets = candidates([primary, second, claude], 1);
  assert.deepEqual(writeTargets(targets, [readOnly, other], need), [targets[2]]);
  assert.deepEqual(writeTargets(targets, [readOnly], need), targets.slice(1));
  assert.deepEqual(writeTargets(targets, [unknown], need), targets);
  assert.deepEqual(writeTargets([targets[0]!], [readOnly, other], need), []);
  assert.deepEqual(planWork({ cpuCores: 1 }, [readOnly], accounts).reuse, [worker.threadId]);
  assert.deepEqual(planWork(need, [readOnly], accounts).startOn, [second.instanceId]);
  assert.deepEqual(planWork(need, [readOnly, other], accounts).startOn, [
    claude.instanceId,
    second.instanceId,
  ]);
  assert.equal(planWork(need, [readOnly], [primary.instanceId]).startNow, 0);
  assert.equal(planWork(need, [unknown], accounts).partitions, null);
  assert.equal(planWork(need, [unknown], accounts).startNow, 0);

  // Both real Codex accounts could edit and read back files with a read-only shell.
  const edits = { fileEdits: true };
  const editor = {
    ...readOnly,
    resources: { ...readOnly.resources, storageMiB: 0, editorWritable: true },
  };
  const locked = { ...same, resources: { ...editor.resources, editorWritable: false } };
  assert.deepEqual(
    reportedResources("T3_CAPACITY " + JSON.stringify(editor.resources)),
    editor.resources,
  );
  assert.deepEqual(planWork(edits, [editor], accounts).reuse, [editor.threadId]);
  assert.deepEqual(planWork(edits, [other], accounts).reuse, [other.threadId]);
  assert.deepEqual(planWork(edits, [locked], accounts).startOn, [primary.instanceId]);
  assert.equal(planWork(edits, [readOnly], accounts).startNow, 0);
  assert.equal(planWork(edits, [unknown], accounts).partitions, null);
  assert.deepEqual(planWork({ ...edits, storageMiB: 1 }, [editor, other], accounts).reuse, [
    other.threadId,
  ]);
  assert.deepEqual(writeTargets(targets, [editor, locked], edits), [targets[0]]);
  assert.deepEqual(writeTargets(targets, [editor, locked], need), [targets[2]]);
  assert.deepEqual(writeTargets([targets[0]!], [editor], need), []);
  assert.deepEqual(writeTargets(targets, [readOnly, locked], edits), [targets[0], targets[2]]);
  assert.deepEqual(writeTargets(targets, [editor, other], edits), [targets[0], targets[2]]);
  assert.match(planWork(edits, [readOnly], accounts).probe, /editorWritable/);
});
