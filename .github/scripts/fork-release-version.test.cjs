const assert = require("node:assert/strict");
const test = require("node:test");
const {
  androidVersionCode,
  cancelSupersededRuns,
  forkRelease,
  nextForkVersion,
} = require("./fork-release-version.cjs");

const tag = (name, sha = "old") => ({ name, commit: { sha } });

test("the first release of an upstream version gets counter 0", () => {
  assert.equal(nextForkVersion("0.1.10", [tag("v0.1.9"), tag("v0.1.10")], "new"), "0.1.1000");
});

test("later releases count up from the highest in the range", () => {
  const tags = [tag("v0.1.1000"), tag("v0.1.1002"), tag("v0.1.1100"), tag("v0.2.1005")];
  assert.equal(nextForkVersion("0.1.10", tags, "new"), "0.1.1003");
  assert.equal(nextForkVersion("0.1.11", tags, "new"), "0.1.1101");
});

test("nightly, preview and other tags are ignored", () => {
  const tags = [tag("v0.1.1050-nightly.20261120.1"), tag("nightly-v0.1.1099"), tag("v0.1.1001x")];
  assert.equal(nextForkVersion("0.1.10", tags, "new"), "0.1.1000");
});

test("a commit that already has a stable tag is not released again", () => {
  assert.equal(nextForkVersion("0.1.10", [tag("v0.1.1000", "same")], "same"), null);
  assert.equal(nextForkVersion("0.1.10", [tag("v0.1.1000-nightly.1", "same")], "same"), "0.1.1000");
});

test("a full range or an unusual upstream version stops the release", () => {
  assert.throws(() => nextForkVersion("0.1.10", [tag("v0.1.1099")], "new"), /No fork version left/);
  assert.throws(() => nextForkVersion("0.1.10-beta.1", [], "new"), /Unsupported upstream version/);
});

test("only main's tip is released", () => {
  const args = { upstreamVersion: "0.1.10", tags: [tag("v0.1.1000", "old")] };
  assert.deepEqual(forkRelease({ ...args, sha: "new", mainTip: "new" }), { version: "0.1.1001" });
  assert.match(forkRelease({ ...args, sha: "old2", mainTip: "new" }).skip, /no longer the tip/);
  assert.match(forkRelease({ ...args, sha: "old", mainTip: "old" }).skip, /already released/);
});

test("the Android versionCode rises with every fork version", () => {
  assert.equal(androidVersionCode("0.1.1001"), 101001);
  const order = ["0.0.0", "0.1.1001", "0.1.1002", "0.1.1100", "0.2.0", "1.0.0", "20.999.99999"];
  const codes = order.map(androidVersionCode);
  assert.deepEqual(
    [...codes].sort((a, b) => a - b),
    codes,
  );
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(codes.at(-1) <= 2100000000);
  assert.throws(() => androidVersionCode("21.0.0"), /No Android versionCode/);
  assert.throws(() => androidVersionCode("0.1.1001-nightly.1"), /Unsupported fork version/);
});

test("a new fork release cancels older releases that cannot publish, then their APKs", async () => {
  const run = (id, display_title, status = "in_progress") => ({ id, display_title, status });
  const publish = (status, conclusion = null) => [
    { name: "Publish GitHub Release", status, conclusion },
  ];
  const runs = {
    "release.yml": [
      run(1, "Release v0.1.1302"),
      run(2, "Release v0.1.1301", "queued"),
      run(3, "Release v0.1.1300"),
      run(4, "Release v0.1.1299", "completed"),
      run(5, "Release"),
      run(6, "Release v0.1.1303"),
      run(7, "Release v0.1.1298"),
      run(8, "Release v0.1.1297"),
      run(9, "Release v0.1.1296"),
    ],
    "fork-android-apk.yml": [
      run(11, "Fork Android APK v0.1.1302"),
      run(12, "Fork Android APK v0.1.1301"),
      run(13, "Fork Android APK v0.1.1300"),
      run(16, "Fork Android APK v0.1.1298"),
      run(17, "Fork Android APK v0.1.1297"),
      run(18, "Fork Android APK v0.1.1296"),
    ],
  };
  const jobs = {
    1: publish("completed", "skipped"),
    2: publish("completed", "failure"),
    3: publish("in_progress"),
    6: publish("completed", "skipped"),
    7: publish("completed", "skipped"),
    8: publish("completed", "failure"),
    9: publish("queued"),
  };
  const asked = [];
  const github = {
    rest: {
      actions: {
        listWorkflowRuns: async ({ workflow_id, event }) => {
          assert.equal(event, "workflow_dispatch");
          return { data: { workflow_runs: runs[workflow_id] } };
        },
        listJobsForWorkflowRun: async ({ run_id }) => ({ data: { jobs: jobs[run_id] ?? [] } }),
        cancelWorkflowRun: async ({ run_id }) => {
          asked.push(run_id);
          if (run_id === 8) throw new Error("409");
        },
      },
    },
  };
  const result = await cancelSupersededRuns({ github, owner: "o", repo: "r", version: "0.1.1302" });
  // 1 is current, 6 newer; 3 is publishing, 9 may yet publish; 8's cancel failed: APK 17 stays.
  assert.deepEqual(asked, [2, 7, 8, 12, 16]);
  assert.deepEqual(result, { cancelled: [2, 7, 12, 16], failed: [8] });
});
