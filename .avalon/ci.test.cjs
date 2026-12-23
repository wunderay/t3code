"use strict";
// tar_keeping_links in .avalon/ci: the cloud's tar wrapper unpacked an archive's outward link
// as a file and failed AcpRegistrySupport.test.ts (2026-12-10); Git Bash on Windows has no
// tar that keeps one.
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const ci = fs.readFileSync(path.join(__dirname, "ci"), "utf8");
const fn = ci.match(/^tar_keeping_links\(\) \{\n[\s\S]*?\n\}\n/m)[0];

// Stand-in tars: "keeps" packs the link's target and makes the link again, "drops" fails.
const KEEPS = `#!/usr/bin/env bash
if [ "$1" = -czf ]; then printf '%s\\t%s' "$5" "$(readlink "$4/$5")" > "$2"
else IFS=$'\\t' read -r name target < "$2"; ln -s "$target" "$4/$name"; fi
`;
const DROPS = "#!/usr/bin/env bash\nexit 1\n";
// The cloud's wrapper: succeeds, but unpacks the link as a plain file.
const FLATTENS = `#!/usr/bin/env bash
if [ "$1" = -czf ]; then printf '%s' "$5" > "$2"; else printf x > "$4/$(cat "$2")"; fi
`;
// Git Bash on Windows copies where `ln -s` should link: no tar there can keep a link.
const links = spawnSync("bash", [
  "-c",
  'd=$(mktemp -d); ln -s x "$d/l"; [ -L "$d/l" ]; s=$?; rm -rf "$d"; exit $s',
]);
const withLinks = { skip: links.status !== 0 && "this bash makes no real symlink" };

// Runs the probe with PATH's tar and the two fixed fallbacks replaced by stand-ins.
function probe(onPath, second, third) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-tar-"));
  const tar = (name, text) => {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "tar"), text, { mode: 0o755 });
    return path.join(dir, name, "tar");
  };
  tar("path", onPath);
  const fallbacks = `${tar("second", second)} ${tar("third", third)}`;
  assert.ok(fn.includes("/usr/bin/tar /bin/tar"));
  const script = `${fn.replace("/usr/bin/tar /bin/tar", fallbacks)}tar_keeping_links`;
  const run = spawnSync("bash", ["-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}/path:${process.env.PATH}` },
  });
  assert.strictEqual(run.status, 0, run.stderr);
  return { dir, out: run.stdout.trim(), err: run.stderr };
}

test("ci tar: PATH's tar keeps the link: nothing to change", withLinks, () => {
  const { out, err } = probe(KEEPS, DROPS, DROPS);
  assert.deepStrictEqual([out, err], ["", ""]);
});

test("ci tar: PATH's tar drops it: a fallback that keeps it goes first", withLinks, () => {
  const { dir, out } = probe(DROPS, DROPS, KEEPS);
  assert.strictEqual(out, path.join(fs.realpathSync(dir), ".tools/tar"));
  assert.strictEqual(fs.readlinkSync(path.join(out, "tar")), path.join(dir, "third/tar"));
});

test(
  "ci tar: PATH's tar exits 0 but flattens the link: a fallback that keeps it goes first",
  withLinks,
  () => {
    const { dir, out } = probe(FLATTENS, DROPS, KEEPS);
    assert.strictEqual(out, path.join(fs.realpathSync(dir), ".tools/tar"));
    assert.strictEqual(fs.readlinkSync(path.join(out, "tar")), path.join(dir, "third/tar"));
  },
);

test("ci tar: no tar keeps it: a warning, and PATH's tar", () => {
  const { out, err } = probe(DROPS, DROPS, DROPS);
  assert.strictEqual(out, "");
  assert.match(err, /warning: no tar here keeps/);
});

// Which tests the gate starts: its own functions, with stand-ins for vp and what is ours.
function starts(call, { near = "", changed = [], ours, files = {} }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ci-near-")));
  const all = {
    near,
    changed: changed.join("\n"),
    ".avalon/ours.cjs": `console.log(${JSON.stringify((ours ?? []).join("\n"))})`,
    ".github/scripts/ci-changes.cjs":
      'exports.readWorkspace = () => [{ name: "mobile", dir: "apps/mobile" }];',
    "apps/mobile/package.json": '{"scripts":{"test":"vp test run"}}',
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const own = ["suite_command", "server_tests_near"].map(
    (name) => ci.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, "m"))[0],
  );
  const script = `${own.join("")}
    vp() { printf '%s\\n' "$@"; }; server_tests() { printf '%s\\n' "$@"; }
    tar_keeping_links() { :; }; affected() { false; }
    ${call}`;
  const env = {
    ...process.env,
    NEAR: "near",
    SCOPE: "changed",
    relevant: "changed",
    SERVER_COORDINATOR: "",
    OURS: "1",
    OURS_TESTS: ours ? "1" : "0",
    all: ours ? "1" : "0",
  };
  const run = spawnSync("bash", ["-c", script], { cwd: dir, encoding: "utf8", env });
  assert.strictEqual(run.status, 0, run.stderr);
  return run.stdout.trim().replaceAll(`${dir}/`, "").split("\n");
}

test("ci tests: a suite's near ones, all of them when it is whole, none when none is near", () => {
  const suite = (near) => starts("suite_command mobile", { near });
  const one = ["test", "run", "--passWithNoTests", "apps/mobile/a.test.ts"];
  assert.deepStrictEqual(suite("mobile\tapps/mobile/a.test.ts\n"), one);
  assert.deepStrictEqual(suite("mobile\tall\tapps/mobile/a.test.ts\n"), ["test", "run"]);
  assert.deepStrictEqual(suite("web\tall\n"), ["mobile: no test near the change"]);
});

test("ci tests: the compiler check covers the changed components, or ours, or all when its setup changed", () => {
  const check = "apps/mobile/src/reactCompilerCoverage.test.ts";
  const near = `mobile\t${check}\n`;
  const names = ["compiles src/a.tsx", "compiles src/ba.tsx", "compiles src/b.tsx", "caches it"];
  const covered = (options) => {
    const args = starts("suite_command mobile", { near, ...options });
    const pattern = new RegExp(args.includes("-t") ? args[args.indexOf("-t") + 1] : "");
    return names.filter((name) => pattern.test(`React Compiler coverage ${name}`));
  };
  const changed = ["apps/mobile/src/a.tsx", "packages/shared/src/b.tsx"];
  assert.deepStrictEqual(covered({ changed }), [names[0], names[3]]);
  assert.deepStrictEqual(covered({ changed: [...changed, "apps/mobile/babel.config.js"] }), names);
  assert.deepStrictEqual(covered({ ours: [check, "apps/mobile/src/b.tsx"] }), names.slice(2));
});

test("ci tests: the server's near ones that exist and need no Chromium, on a sync all of ours", () => {
  const files = {
    "apps/server/src/a.test.ts": "",
    "apps/server/src/browser.test.ts": 'import "playwright-core";',
    "apps/server/src/policy/p.test.ts": "",
  };
  const near = `t3\tall\t${["a", "browser", "gone"].map((n) => `apps/server/src/${n}.test.ts`).join("\t")}\n`;
  assert.deepStrictEqual(starts("server_tests_near", { near, files }), [
    "every server test is affected; those not near the change wait for ci-full",
    "left to ci-full, needs Chromium: src/browser.test.ts",
    "src/a.test.ts",
  ]);
  const ours = ["apps/server/src/a.test.ts", "apps/server/src/a.ts"];
  const sync = starts("server_tests_near", { ours, files });
  assert.deepStrictEqual(sync, ["src/a.test.ts", "src/policy/p.test.ts"]);
});
