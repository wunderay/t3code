import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ProcessRunner from "../../processRunner.ts";
import { type Call, fakeRunner, remoteRun } from "./CloudDriver.testkit.ts";
import * as CodexCloud from "./codexCloud.ts";

type Rules = Parameters<typeof fakeRunner>[0];

/** `recorded` is done once a run's end is written, as the driver's last step. */
const driver = (rules: Rules, calls: Array<Call> = [], recorded?: Deferred.Deferred<void>) =>
  CodexCloud.make.pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: (input) =>
        fakeRunner(rules, calls)
          .run(input)
          .pipe(
            Effect.tap(() =>
              recorded && input.args[0] === "update-ref"
                ? Deferred.succeed(recorded, undefined)
                : Effect.void,
            ),
          ),
    }),
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provideService(HostProcess.HomeDirectory, "/nonexistent-test-home"),
    Effect.provide(NodeServices.layer),
  );

const submission = {
  repository: "/repo",
  base: "b".repeat(40),
  sourceBranch: "main",
  environment: "env-r",
  branch: "coordinator/assignment-1",
  brief: "Build the thing.",
  model: "gpt-6",
  effort: "high",
  login: null,
};

const THREAD = "6b1cd40b-1ca0-83ea-a66a-5eb312c331a9";
const PATCH = "diff --git a/x b/x\n";
const REF = `refs/t3/codex-cloud/${THREAD}`;
/** What git says once the run ended as `end`. */
const ended = (end: "ready" | "failed") =>
  [
    [["git", "for-each-ref"], { stdout: `${REF}/${end}\n` }],
    [["git", "cat-file"], { stdout: PATCH }],
  ] as const;
const lines = (...events: ReadonlyArray<object>) =>
  events.map((event) => JSON.stringify(event)).join("\n") + "\n";
const finished = (message: string, end: object = { type: "turn.completed" }) =>
  lines(
    { type: "thread.started", thread_id: THREAD },
    { type: "item.completed", item: { id: "m", type: "agent_message", text: message } },
    end,
  );
const REPLY = `Done.\n\n\`\`\`diff\n${PATCH}\`\`\``;

/** A driver whose one submitted run ended with `stdout`, and that run. */
const submitted = (stdout: string, rules: Rules = [], calls: Array<Call> = []) =>
  Effect.gen(function* () {
    const recorded = yield* Deferred.make<void>();
    const codex = yield* driver([[["codex"], { stdout }], ...rules], calls, recorded);
    const handle = yield* codex.submit(submission);
    yield* Deferred.await(recorded);
    return { codex, run: remoteRun({ handle }) };
  });

it.effect("submits a new cloud thread on the environment and model, the brief on stdin", () =>
  Effect.gen(function* () {
    const calls: Array<Call> = [];
    const { run } = yield* submitted(finished(REPLY), [], calls);
    assert.equal(run.handle, THREAD);
    assert.deepEqual(calls[0]!.args, [
      "exec",
      "--cloud",
      "--json",
      "--env",
      "env-r",
      "-m",
      "gpt-6",
      "-",
    ]);
    assert.equal(calls[0]!.cwd, "/repo");
    assert.include(calls[0]!.stdin, "Build the thing.");
    assert.include(calls[0]!.stdin, `commit ${"b".repeat(40)} of branch main`);
    assert.include(calls[0]!.stdin, "```diff");
    assert.include(calls[0]!.stdin, "--no-index");
  }),
);

it.effect("a run's end is kept as a ref holding its diff, ready or failed", () =>
  Effect.gen(function* () {
    for (const [stdout, end] of [
      [finished(REPLY), "ready"],
      [finished(REPLY, { type: "turn.failed" }), "failed"],
    ] as const) {
      const calls: Array<Call> = [];
      yield* submitted(stdout, [[["git", "hash-object"], { stdout: "e".repeat(40) }]], calls);
      const kept = calls.filter((call) => call.command === "git");
      assert.deepEqual(
        kept.map((call) => [call.args, call.stdin, call.cwd]),
        [
          [["hash-object", "-w", "--stdin"], PATCH, "/repo"],
          [["update-ref", `${REF}/${end}`, "e".repeat(40)], undefined, "/repo"],
        ],
      );
    }
  }),
);

it.effect("a refused submission or one that starts no thread is no hand-out", () =>
  Effect.gen(function* () {
    const refused = yield* driver([[["codex"], { stderr: "auth", code: 1 }]]);
    assert.equal((yield* refused.submit(submission).pipe(Effect.result))._tag, "Failure");
    const silent = yield* driver([[["codex"], { stdout: "ok\n" }]]);
    assert.equal((yield* silent.submit(submission).pipe(Effect.result))._tag, "Failure");
  }),
);

it.effect("status is the run's recorded end; unrecorded is out, a legacy task is gone", () =>
  Effect.gen(function* () {
    const run = remoteRun({ handle: THREAD });
    for (const [rules, expected] of [
      [ended("ready"), "ready"],
      [ended("failed"), "failed"],
      [[], "out"],
      [[[["git", "for-each-ref"], { code: 1 }]], "out"],
    ] as const) {
      const codex = yield* driver(rules);
      assert.equal(yield* codex.status(run), expected);
    }
    const codex = yield* driver([]);
    assert.equal(yield* codex.status(remoteRun({ handle: "task_e123" })), "gone");
  }),
);

it.effect("the diff is the last diff block of the final message", () =>
  Effect.sync(() => {
    assert.equal(CodexCloud.finalDiff(REPLY), PATCH);
    assert.equal(
      CodexCloud.finalDiff(`\`\`\`diff\nold\n\`\`\`\n${REPLY}`.replace(/\n/g, "\r\n")),
      PATCH,
    );
    assert.equal(CodexCloud.finalDiff("No changes."), "");
  }),
);

/** A driver for a run that ended ready with PATCH, collected after a restart. */
const collector = (rules: Rules = [], calls: Array<Call> = []) =>
  Effect.map(driver([...rules, ...ended("ready")], calls), (codex) => ({
    codex,
    run: remoteRun({ handle: THREAD }),
  }));

it.effect(
  "collect applies the diff three-way on the base, pushes under an empty lease, and tidies",
  () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const { codex, run } = yield* collector(
        [[["git", "rev-parse"], { stdout: `${"c".repeat(40)}\n` }]],
        calls,
      );
      assert.deepEqual(yield* codex.collect(run), { head: "c".repeat(40) });
      const git = calls
        .filter((call) => call.command === "git")
        .map((call) => call.args.slice(0, 2));
      assert.deepEqual(git, [
        ["cat-file", "blob"],
        ["ls-remote", "origin"],
        ["worktree", "add"],
        ["apply", "--index"],
        ["commit", "-m"],
        ["rev-parse", "HEAD"],
        ["push", "--force-with-lease=refs/heads/coordinator/assignment-1:"],
        ["worktree", "remove"],
      ]);
      const apply = calls.find((call) => call.args[0] === "apply")!;
      assert.include(apply.args, "--3way");
      assert.equal(apply.stdin, PATCH);
      assert.notInclude(calls.find((call) => call.args[0] === "push")!.args, "--force");
    }),
);

it.effect("a diff that cannot become a pushed commit ends the run, with no worktree left", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const [failing, step] of [
      [["git", "worktree", "add"], "the worktree could not be made"],
      [["git", "apply"], "the diff does not apply"],
      [["git", "commit"], "the diff left nothing to commit"],
      [["git", "push"], "coordinator/assignment-1 could not be pushed"],
    ] as const) {
      const calls: Array<Call> = [];
      const { codex, run } = yield* collector([[failing, { code: 1 }]], calls);
      assert.deepEqual(yield* codex.collect(run), {
        refused: `Codex cloud task ${THREAD}: ${step}`,
      });
      const folder = calls.find((call) => call.args[0] === "worktree")!.args[3]!;
      assert.isFalse(yield* fs.exists(folder), step);
    }
    const { codex, run } = yield* collector([[["git", "cat-file"], { stdout: "\n" }]]);
    assert.deepEqual(yield* codex.collect(run), {
      refused: `Codex cloud task ${THREAD} produced no diff`,
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("an unread diff is retried, and a head this host already pushed is taken as is", () =>
  Effect.gen(function* () {
    const unread = yield* collector([[["git", "cat-file"], { code: 1 }]]);
    assert.equal((yield* unread.codex.collect(unread.run).pipe(Effect.result))._tag, "Failure");
    const calls: Array<Call> = [];
    const { codex, run } = yield* collector(
      [[["git", "ls-remote"], { stdout: `${"d".repeat(40)}\trefs/heads/x\n` }]],
      calls,
    );
    assert.deepEqual(yield* codex.collect(run), { head: "d".repeat(40) });
    assert.isUndefined(calls.find((call) => call.args[0] === "apply"));
  }),
);
