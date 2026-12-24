"use strict";
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { oursSet, existing, testsOf } = require("./ours.cjs");

const run = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd });

// A project whose list names one of its files; `bar.test.ts` came from upstream.
function project(header = "# upstream abc") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ours-"));
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  };
  write(".avalon/upstream.rev", "abc\n");
  write(".avalon/ours", `${header}\napps/web/src/foo.test.ts\napps/web/src/foo.ts\n`);
  for (const f of ["foo.test.ts", "foo.ts", "bar.test.ts", "bar.ts"])
    write(`apps/web/src/${f}`, "x\n");
  run(root, "init", "-q");
  run(root, "add", "-A");
  run(root, "commit", "-qm", "list");
  return { root, write };
}
const inProject = (root, fn) => {
  const before = process.cwd();
  process.chdir(root);
  try {
    return fn();
  } finally {
    process.chdir(before);
  }
};

test("ours: the listed files, and nothing of what only upstream holds", () => {
  const { root } = project();
  const set = inProject(root, oursSet);
  assert.deepStrictEqual([...set].sort(), ["apps/web/src/foo.test.ts", "apps/web/src/foo.ts"]);
  assert.deepStrictEqual(
    inProject(root, () => existing(set)),
    ["apps/web/src/foo.test.ts", "apps/web/src/foo.ts"],
  );
});

test("ours: a file changed or added since the list is ours, committed or not", () => {
  const { root, write } = project();
  write("apps/web/src/bar.ts", "changed\n");
  run(root, "commit", "-qam", "a change of ours");
  write("apps/web/src/new.test.ts", "new\n");
  const set = inProject(root, oursSet);
  assert.ok(set.has("apps/web/src/bar.ts") && set.has("apps/web/src/new.test.ts"));
  assert.ok(!set.has("apps/web/src/bar.test.ts"));
});

test("ours: a list for another upstream revision is not trusted", () => {
  const { root } = project("# upstream old");
  assert.strictEqual(inProject(root, oursSet), null);
});

test("ours: a sync brings upstream files in without making them ours", () => {
  // The sync commit rewrites the list for the new revision, so files it changed stay out.
  const { root, write } = project();
  write("apps/web/src/bar.test.ts", "upstream's new version\n");
  write(".avalon/upstream.rev", "def\n");
  write(".avalon/ours", "# upstream def\napps/web/src/foo.ts\n");
  run(root, "add", "-A");
  run(root, "commit", "-qm", "sync");
  const set = inProject(root, oursSet);
  assert.deepStrictEqual([...set], ["apps/web/src/foo.ts"]);
});

test("ours: a list cut off by a shallow clone is not trusted", () => {
  const { root, write } = project();
  write("apps/web/src/bar.ts", "changed\n");
  run(root, "commit", "-qam", "a change of ours");
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), "ours-shallow-"));
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${root}`, clone]);
  assert.strictEqual(inProject(clone, oursSet), null);
  // With the whole history in hand it is trusted again.
  const deep = fs.mkdtempSync(path.join(os.tmpdir(), "ours-deep-"));
  execFileSync("git", ["clone", "-q", "--depth", "10", `file://${root}`, deep]);
  assert.ok(inProject(deep, oursSet).has("apps/web/src/bar.ts"));
});

// The workspace as ci-changes.cjs reads it: the packages a test may import by name.
const WS = [
  { name: "@t3tools/web", dir: "apps/web" },
  { name: "@t3tools/mobile", dir: "apps/mobile" },
  { name: "@t3tools/contracts", dir: "packages/contracts" },
];
const testsIn = (root, dir) =>
  inProject(root, () => {
    const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" });
    return testsOf(oursSet(), dir, tracked.split("\n").filter(Boolean), WS);
  });
// Commits the files into the list's commit, as if they came from upstream with it.
const official = (root, write, files) => {
  for (const [f, text] of Object.entries(files)) write(f, text);
  run(root, "add", "-A");
  run(root, "commit", "-q", "--amend", "-m", "list");
};

test("ours: the tests of ours are ours and the official tests named after or importing ours", () => {
  const { root, write } = project();
  official(root, write, {
    "apps/web/src/foo.logic.test.ts": "x\n",
    "apps/web/src/food.test.ts": "x\n",
    "apps/web/src/food.ts": "x\n",
    // Before 2026-12-10 an official test only importing foo.ts did not run: it does now.
    "apps/web/src/bar.test.ts": 'import { foo } from "./foo.ts";\n',
    "apps/web/src/other/foo.test.ts": 'import "../foo";\n',
    "apps/web/src/types.test.ts": 'import type { Foo } from "./foo.ts";\n',
    "apps/web/src/alias.test.ts": 'import "~/foo";\n',
    "apps/web/src/everyComponent.test.ts": 'fs.readdirSync("src");\n',
    "apps/mobile/src/foo.test.ts": 'import "../../web/src/foo.ts";\n',
    // Of the server's, many read a folder they made: only a sync runs its tests of ours.
    "apps/server/src/reads.test.ts": 'fs.readdirSync("made");\n',
  });
  assert.deepStrictEqual(testsIn(root, "apps/server"), []);
  assert.deepStrictEqual(testsIn(root, "apps/web"), [
    "apps/web/src/alias.test.ts",
    "apps/web/src/bar.test.ts",
    "apps/web/src/everyComponent.test.ts",
    "apps/web/src/foo.logic.test.ts",
    "apps/web/src/foo.test.ts",
    "apps/web/src/other/foo.test.ts",
  ]);
  // An official test runs once the change touches it or the file it is named after.
  write("apps/web/src/food.ts", "changed\n");
  run(root, "commit", "-qam", "a change of ours");
  assert.ok(testsIn(root, "apps/web").includes("apps/web/src/food.test.ts"));
});

test("ours: a test of ours in another package is not this package's", () => {
  const { root, write } = project();
  write("apps/mobile/src/baz.test.ts", "x\n");
  assert.ok(!testsIn(root, "apps/web").some((f) => f.startsWith("apps/mobile/")));
  assert.deepStrictEqual(testsIn(root, "apps/mobile"), ["apps/mobile/src/baz.test.ts"]);
});

test("ours: a package export of ours selects its importers, a barrel or broad file does not", () => {
  const { root, write } = project();
  const many = {};
  for (let i = 0; i < 51; i++) many[`apps/web/src/many${i}.test.ts`] = 'import "./shared.ts";\n';
  official(root, write, {
    ...many,
    "packages/contracts/package.json": JSON.stringify({
      exports: { ".": "./src/index.ts", "./settings": { import: "./src/settings.ts" } },
    }),
    "apps/web/src/settings.unit.test.ts": 'import "@t3tools/contracts/settings";\n',
    "apps/web/src/barrel.unit.test.ts": 'import { x } from "@t3tools/contracts";\n',
    "apps/web/src/unlisted.unit.test.ts": 'import "@t3tools/contracts/src/settings.ts";\n',
  });
  write("packages/contracts/src/index.ts", "ours\n");
  write("packages/contracts/src/settings.ts", "ours\n");
  write("apps/web/src/shared.ts", "ours\n");
  assert.deepStrictEqual(
    testsIn(root, "apps/web").filter((f) => !/foo/.test(f)),
    ["apps/web/src/settings.unit.test.ts"],
  );
});

test("ours: a vite config of ours is broad; the tests it adds are ours and run", () => {
  // As apps/mobile/vite.config.ts at 06d91822: upstream's react test list plus three of ours.
  const { root, write } = project();
  official(root, write, {
    "apps/mobile/vite.config.ts": 'const reactTests = ["src/up.test.tsx"];\n',
    "apps/mobile/src/up.test.tsx": "x\n",
  });
  write(
    "apps/mobile/vite.config.ts",
    'const reactTests = ["src/up.test.tsx", "src/new.test.tsx"];\n',
  );
  write("apps/mobile/src/new.test.tsx", "x\n");
  assert.deepStrictEqual(testsIn(root, "apps/mobile"), ["apps/mobile/src/new.test.tsx"]);
});

test("ours: an import that cannot be followed runs the whole suite", () => {
  for (const [file, text] of [
    ["apps/web/src/hash.test.ts", 'import "@/foo";\n'],
    ["apps/web/src/gone.test.ts", 'import "./deleted";\n'],
  ]) {
    const { root, write } = project();
    official(root, write, { [file]: text, "apps/web/src/deleted.ts": "x\n" });
    fs.rmSync(path.join(root, "apps/web/src/deleted.ts")); // deleted by us: still ours
    assert.strictEqual(testsIn(root, "apps/web"), null, file);
  }
  // A subpath import resolves through the package's imports map, which may name a file of ours.
  for (const imports of [{ "#foo": "./src/foo.ts" }, undefined]) {
    const { root, write } = project();
    official(root, write, {
      "apps/web/package.json": JSON.stringify({ imports }),
      "apps/web/src/sub.test.ts": 'import "#foo";\n',
    });
    assert.strictEqual(Array.isArray(testsIn(root, "apps/web")), !imports, "imports map");
  }
  // A workspace subpath a wildcard or unresolvable exports map leaves unknown may be ours.
  for (const exports of [{ "./*": "./src/*.ts" }, { "./settings": { require: "./x.cjs" } }]) {
    const { root, write } = project();
    official(root, write, {
      "packages/contracts/package.json": JSON.stringify({ exports }),
      "apps/web/src/sub.test.ts": 'import "@t3tools/contracts/settings";\n',
    });
    write("packages/contracts/src/settings.ts", "ours\n");
    assert.strictEqual(testsIn(root, "apps/web"), null, JSON.stringify(exports));
  }
  // A path that names neither a file nor one of ours cannot reach ours.
  const { root, write } = project();
  official(root, write, { "apps/web/src/fixture.test.ts": 'const code = `import "./nowhere"`;\n' });
  assert.ok(Array.isArray(testsIn(root, "apps/web")));
});
