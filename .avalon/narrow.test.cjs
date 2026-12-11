"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setupFiles, narrow, classify, selection } = require("./narrow.cjs");

// web and api depend on shared; web runs a setup file of shared's whose name says nothing
// of setup, and api's setup imports a workspace package.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "narrow-"));
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  };
  write("packages/shared/src/testing/providerEnv.ts", 'import * as H from "../HostProcess.js";\n');
  write("packages/shared/src/HostProcess.ts", 'import type { T } from "@x/contracts";\n');
  write("packages/shared/src/util.ts", 'export const y = "./not-an-import";\n');
  write("packages/contracts/src/index.ts", "export type T = 1;\n");
  write("packages/flags/src/index.ts", "export const on = 1;\n");
  write("apps/web/src/app.ts", 'import { y } from "@x/shared/util";\n');
  write(
    "apps/web/vite.config.ts",
    'export default { test: { setupFiles: [\n  "../../packages/shared/src/testing/providerEnv.ts",\n] } };\n',
  );
  write("apps/api/test/setup.ts", 'import { on } from "@x/flags";\n');
  write(
    "apps/api/vite.config.ts",
    'export default { test: { globalSetup: "./test/setup.ts" } };\n',
  );
  const ws = [
    { name: "@x/contracts", dir: "packages/contracts", deps: [] },
    { name: "@x/flags", dir: "packages/flags", deps: [] },
    { name: "@x/shared", dir: "packages/shared", deps: ["@x/contracts"] },
    { name: "@x/web", dir: "apps/web", deps: ["@x/shared"] },
    { name: "@x/api", dir: "apps/api", deps: ["@x/shared", "@x/flags"] },
  ];
  // As ci-changes.cjs decides: a package's files affect it and its dependents.
  const decide = ([f]) => {
    const own = ws.find((p) => f.startsWith(`${p.dir}/`));
    const found = new Set([own.name]);
    for (let grew = true; grew;) {
      grew = false;
      for (const q of ws)
        if (!found.has(q.name) && q.deps.some((d) => found.has(d))) {
          found.add(q.name);
          grew = true;
        }
    }
    return { affected: [...found] };
  };
  return { root, ws, decide, write };
}
const narrowed = (fx, file) =>
  narrow([file], fx.ws, fx.decide, setupFiles(fx.root, fx.ws))
    .filter((n) => n === "@x/web" || n === "@x/api")
    .sort();

test("finds each suite's setup files, what they run, and the packages they import", () => {
  const fx = fixture();
  const setup = setupFiles(fx.root, fx.ws);
  assert.deepStrictEqual([...setup.get("@x/web").files].sort(), [
    "packages/shared/src/HostProcess.ts",
    "packages/shared/src/testing/providerEnv.ts",
  ]);
  assert.deepStrictEqual(setup.get("@x/web").dirs, []); // a type-only import runs nothing
  assert.deepStrictEqual(setup.get("@x/api").dirs, ["packages/flags/"]);
});

test("narrows a dependent suite for plain source, never for what its setup runs", () => {
  const fx = fixture();
  assert.deepStrictEqual(narrowed(fx, "packages/shared/src/util.ts"), ["@x/api", "@x/web"]);
  assert.deepStrictEqual(narrowed(fx, "packages/shared/src/testing/providerEnv.ts"), ["@x/api"]);
  assert.deepStrictEqual(narrowed(fx, "packages/shared/src/HostProcess.ts"), ["@x/api"]);
  // web does not reach flags at all; api runs it in its setup.
  assert.deepStrictEqual(narrowed(fx, "packages/flags/src/index.ts"), ["@x/web"]);
});

test("narrows nothing when what runs before the tests cannot be read", () => {
  for (const [file, text] of [
    ["apps/web/vite.config.ts", "export default { test: { setupFiles: [...shared] } };\n"],
    ["apps/web/vite.config.ts", "export default { test: { setupFiles } };\n"],
    ["packages/shared/src/testing/providerEnv.ts", 'import "./missing.ts";\n'],
    ["packages/shared/src/testing/providerEnv.ts", 'import { a } from "~/alias";\n'],
  ]) {
    const fx = fixture();
    fx.write(file, text);
    assert.strictEqual(setupFiles(fx.root, fx.ws), null, text);
    assert.deepStrictEqual(narrow(["packages/shared/src/util.ts"], fx.ws, fx.decide, null), []);
  }
});

test("a suite's own files and files read without an import select by name", () => {
  const fx = fixture();
  const plan = (f) => classify([f], fx.ws, fx.decide, setupFiles(fx.root, fx.ws));
  // web's own file: web is "mention", the suites depending on shared stay "related".
  assert.deepStrictEqual(plan("apps/web/src/app.ts").mention, ["@x/web"]);
  // what the config imports reaches web in full
  fx.write("apps/web/vite.config.ts", 'import "./src/cfg.ts";\nexport default { test: {} };\n');
  fx.write("apps/web/src/cfg.ts", "export const a = 1;\n");
  const p = plan("apps/web/src/cfg.ts");
  assert.ok(!p.mention.includes("@x/web") && !p.related.includes("@x/web"));
  // a config import that cannot be followed makes the suite run in full
  fx.write("apps/web/vite.config.ts", 'import "~/alias";\nexport default { test: {} };\n');
  const q = plan("apps/web/src/app.ts");
  assert.ok(!q.mention.includes("@x/web") && !q.related.includes("@x/web"));
});

test("selection: importers by name, scanning tests, and no guess for what cannot be searched", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-"));
  const grep = (hits) => (root, d, args) => (args[0] === "-F" ? hits.names : hits.scans);
  const hits = {
    names: ["pkg/a.test.ts", "pkg/helper.ts"],
    scans: ["pkg/walk.test.ts", "pkg/walk.ts"],
  };
  assert.deepStrictEqual(selection(dir, "pkg", ["pkg/src/Widget.ts"], grep(hits)).sort(), [
    "pkg/a.test.ts",
    "pkg/helper.ts",
    "pkg/src/Widget.ts",
    "pkg/walk.test.ts",
  ]);
  assert.strictEqual(selection(dir, "pkg", ["pkg/src/index.ts"], grep(hits)), null);
  assert.strictEqual(selection(dir, "pkg", ["pkg/src/ab.ts"], grep(hits)), null);
  assert.strictEqual(
    selection(dir, "pkg", ["pkg/src/Widget.ts"], grep({ names: ["pkg/data.json"], scans: [] })),
    null,
  );
  assert.deepStrictEqual(
    selection(
      dir,
      "pkg",
      ["pkg/src/Widget.ts"],
      grep({ names: ["pkg/x.css", "pkg/__snapshots__/a.snap"], scans: [] }),
    ),
    ["pkg/src/Widget.ts"],
  );
});

test("a workspace package a vite config imports runs the suite in full, by file when exports say which", () => {
  const fx = fixture();
  fx.write("packages/shared/package.json", '{"exports":{"./util":{"import":"./src/util.ts"}}}\n');
  fx.write("packages/shared/src/other.ts", "export const z = 1;\n");
  fx.write(
    "apps/web/vite.config.ts",
    'import { y } from "@x/shared/util";\nimport "@x/flags";\nexport default { test: {} };\n',
  );
  const plan = (f) => classify([f], fx.ws, fx.decide, setupFiles(fx.root, fx.ws));
  const ran = (p) => p.related.includes("@x/web") || p.mention.includes("@x/web");
  assert.ok(!ran(plan("packages/shared/src/util.ts"))); // the exported file
  assert.ok(ran(plan("packages/shared/src/other.ts"))); // the rest of the package
  assert.ok(!ran(plan("packages/flags/src/index.ts"))); // no exports map: its whole directory
});
