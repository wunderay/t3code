"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { manifests, near } = require("./near.cjs");

// web depends on shared. `importsOf` resolves from the working directory, as in the gate.
function run(files, changed, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "near-"));
  const before = process.cwd();
  process.chdir(root);
  try {
    const all = {
      "packages/shared/package.json": '{"exports":{"./util":"./src/util.ts"}}',
      "packages/shared/src/util.ts": "export const u = 1;",
      ...files,
    };
    for (const [f, text] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    }
    const ws = [
      { name: "shared", dir: "packages/shared", deps: [] },
      { name: "web", dir: "apps/web", deps: ["shared"] },
      { name: "t3", dir: "apps/server", deps: ["shared"] },
    ];
    const suites = near({
      changed,
      affected: new Set(options.affected ?? ["shared", "web"]),
      plan: options.plan ?? { related: ["web"], mention: ["shared"] },
      tracked: Object.keys(all),
      ws,
      grep: ([mode, ...rest]) => {
        const words = rest.filter((a) => a !== "-e");
        return Object.keys(all).filter((f) =>
          words.some((w) => (mode === "-F" ? all[f].includes(w) : new RegExp(w).test(all[f]))),
        );
      },
    });
    return Object.fromEntries(suites);
  } finally {
    process.chdir(before);
  }
}
const UTIL = "packages/shared/src/util.ts";
const importing = (n, spec, dir) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`${dir}/t${i}.test.ts`, `import "${spec}";`]),
  );

test("near: tests beside a change, importing it, and one file away, but no further", () => {
  const files = {
    "packages/shared/src/util.test.ts": "",
    "packages/shared/src/util.edge.test.ts": "",
    "packages/shared/src/utility.test.ts": "",
    "apps/web/src/direct.test.ts": 'import { u } from "shared/util";',
    "apps/web/src/a.ts": 'import { u } from "shared/util";',
    "apps/web/src/one.test.ts": 'import "./a.ts";',
    "apps/web/src/b.ts": 'import "./a.ts";',
    "apps/web/src/two.test.ts": 'import "./b.ts";',
    "apps/web/src/types.test.ts": 'import type { U } from "shared/util";',
  };
  assert.deepStrictEqual(run(files, [UTIL]), {
    shared: ["packages/shared/src/util.edge.test.ts", "packages/shared/src/util.test.ts"],
    web: ["apps/web/src/direct.test.ts", "apps/web/src/one.test.ts"],
  });
});

test("near: a file nearly every test imports picks only the tests beside it", () => {
  const beside = { "packages/shared/src/util.test.ts": "" };
  const many = importing(51, "shared/util", "apps/web/src");
  assert.deepStrictEqual(run({ ...beside, ...many }, [UTIL]).web, []);
  const some = importing(50, "shared/util", "apps/web/src");
  assert.strictEqual(run({ ...beside, ...some }, [UTIL]).web.length, 50);
  const between = (n) => ({
    "apps/web/src/a.ts": 'import "shared/util";',
    ...importing(n, "./a.ts", "apps/web/src"),
  });
  assert.strictEqual(run(between(5), [UTIL]).web.length, 5);
  assert.deepStrictEqual(run(between(6), [UTIL]).web, []);
  const barrel = { "apps/web/src/index.ts": "", ...importing(1, "./index.ts", "apps/web/src") };
  assert.deepStrictEqual(run(barrel, ["apps/web/src/index.ts"]).web, []);
});

test("near: a test named after what imports the change, unless nearly every test does", () => {
  const files = {
    "apps/web/src/a.ts": 'import "shared/util";',
    "apps/web/src/a.logic.test.ts": 'import "./b.ts";',
    "apps/web/src/b.test.ts": 'import "./b.ts";',
  };
  assert.deepStrictEqual(run(files, [UTIL]).web, ["apps/web/src/a.logic.test.ts"]);
  const many = importing(51, "shared/util", "apps/web/src/many");
  assert.deepStrictEqual(run({ ...files, ...many }, [UTIL]).web, []);
});

test("near: a test that may import a change runs, a deleted one does not", () => {
  const files = { "apps/web/src/left.test.ts": 'import "./gone";' };
  const gone = ["apps/web/src/gone.ts", "apps/web/src/gone.test.ts"];
  assert.deepStrictEqual(run(files, gone).web, ["apps/web/src/left.test.ts"]);
});

test("near: a test that lists folders runs whatever changed, but for the server's, which list temporary ones", () => {
  const files = {
    "packages/shared/src/walk.test.ts": "readdirSync(dir)",
    "apps/server/src/walk.test.ts": "readdirSync(dir)",
  };
  const plan = { related: [], mention: ["shared", "t3"] };
  assert.deepStrictEqual(run(files, [UTIL], { affected: ["shared", "t3"], plan }), {
    shared: ["packages/shared/src/walk.test.ts"],
    t3: [],
  });
});

test("near: tests reading a changed file by its path, not those naming a namesake", () => {
  const files = {
    "apps/web/src/reads.test.ts": 'read("../../../packages/shared/src/util.ts");',
    "apps/web/src/tail.test.ts": "read(`${root}/shared/src/util.ts`);",
    "apps/web/src/namesake.test.ts": 'import "./util.ts";',
    "apps/web/src/util.ts": "",
  };
  assert.deepStrictEqual(run(files, [UTIL]), {
    shared: [],
    web: ["apps/web/src/reads.test.ts", "apps/web/src/tail.test.ts"],
  });
});

test("near: a suite runs whole for its config, its setup, unread data and a change of everything", () => {
  const files = { "packages/shared/src/util.test.ts": "", "packages/shared/data.json": "{}" };
  const beside = "packages/shared/src/util.test.ts";
  const config = run(files, ["packages/shared/vite.config.ts"]);
  assert.deepStrictEqual(config, { shared: ["all"], web: [] });
  assert.deepStrictEqual(run(files, ["packages/shared/data.json"]).shared, ["all"]);
  const other = { ...files, "apps/web/src/r.test.ts": 'read("packages/shared/data.json");' };
  const read = run(other, ["packages/shared/data.json"]);
  assert.deepStrictEqual(read, { shared: ["all"], web: ["apps/web/src/r.test.ts"] });
  const kit = "packages/shared/src/testing/kit.ts";
  const users = {
    ...files,
    [kit]: "",
    ...importing(51, "./testing/kit.ts", "packages/shared/src"),
  };
  assert.deepStrictEqual(run(users, [kit]).shared, ["all"]);
  const setup = { plan: { related: ["web"], mention: [] } };
  assert.deepStrictEqual(run(files, [UTIL], setup), { shared: ["all", beside], web: [] });
  const every = run(files, [UTIL], { affected: ["shared", "web", "t3"] });
  assert.deepStrictEqual(every, { shared: ["all", beside], web: ["all"], t3: ["all"] });
});

test("manifests: a new export stands for its file, any other edit for the package.json", () => {
  const pkg = (o) => JSON.stringify({ name: "x", ...o });
  const changed = (before, after) =>
    manifests(
      ["p/package.json"],
      () => before,
      () => after,
    );
  const was = pkg({ exports: { ".": "./a.ts" } });
  const added = { ".": "./a.ts", "./b": { types: "./b.d.ts", import: "./b.ts" } };
  assert.deepStrictEqual(changed(was, pkg({ exports: added })), ["p/b.d.ts", "p/b.ts"]);
  assert.deepStrictEqual(changed(was, pkg({ exports: added, type: "module" })), ["p/package.json"]);
  assert.deepStrictEqual(changed(was, pkg({ exports: {} })), ["p/package.json"]);
  assert.deepStrictEqual(changed("", was), ["p/package.json"]);
});
