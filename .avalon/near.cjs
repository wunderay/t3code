// The tests near a change, for .avalon/ci (the owner, 2026-12-08: "only the tests that directly
// touch the change should run"). Of the changed paths on stdin, `manifests` prints each, but for a
// package.json with nothing new except exports the files those name; `tests` prints a line for each
// affected suite: name[<TAB>all][<TAB>test]..., with `all` when it must run whole.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { IMPORTS, classify, setupFiles } = require("./narrow.cjs");
const { importsOf } = require("./ours.cjs");

const TEST = /\.test\.[cm]?[jt]sx?$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
const CONFIG = /(^|\/)vite(st)?\.config\.[cm]?[jt]s$/;
const SUPPORT = /(^|\/)(fixtures|testkit|testing|testUtils|tests?|__tests__)\//;
// The i18n step checks these against the source.
const CATALOG = /\/i18n\/translations\/[^/]+\.json$/;
// They walk the tree or run tools over it, so no import or name links them to a change. Not the
// server's, which walk temporary folders: 17 files, seven minutes of tests, whatever had changed.
const SCANNING =
  "readdir|globSync|fast-glob|\\.glob\\(|import\\.meta\\.glob|ls-files|opendir|\\bwalk\\w*\\(";
// With more direct test importers a file is like a barrel: they test other code. BETWEEN is for a
// file between the change and a test (20 took a third more server time to find 0.8% more). Of the
// tests that 5,167 official commits (2026-12-08 to 22) had to edit, this runs 99% of the clients'
// and 95% of the server's, in 6 and 7 files a commit; `vitest related` took 94 and 90.
const BROAD = 50;
const BETWEEN = 5;

// A test that names `f` in a string by its path (from the test, or its last folders) or, when
// `f` is no source or is of the test's own suite, by its name alone.
function reads(text, test, f, bare) {
  const base = path.basename(f).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [, spec] of text.matchAll(new RegExp(`["'\`}]([^"'\`}\n]*?${base})["'\`]`, "g"))) {
    if (spec === path.basename(f) ? bare : path.join(path.dirname(test), spec) === f) return true;
    const tail = spec.replace(/^(\.?\.?\/)+/, "");
    if (!spec.startsWith("./") && tail.includes("/") && `/${f}`.endsWith(`/${tail}`)) return true;
  }
  return false;
}

const lines = (text) => text.split("\n").filter(Boolean);

function manifests(files, show, read) {
  const { isDeepStrictEqual: same } = require("util");
  return files.flatMap((f) => {
    if (path.basename(f) !== "package.json") return [f];
    try {
      const { exports: before, ...was } = JSON.parse(show(f));
      const { exports: after, ...is } = JSON.parse(read(f));
      if (!same(was, is)) return [f];
      const named = (v) => (typeof v === "string" ? [v] : Object.values(v ?? {}).flatMap(named));
      const added = Object.keys(after).filter((k) => !same(before[k], after[k]));
      // Nothing new to test: an entry went away, which only the type check can see.
      if (added.length === 0) return [f];
      return [...new Set(added.flatMap((k) => named(after[k])))].map((t) =>
        path.posix.join(path.posix.dirname(f), t),
      );
    } catch {
      return [f]; // added, deleted or not understood
    }
  });
}

// `grep(args)`: the tracked and new files a `git grep -l` lists. `tracked`: the project's files.
function near({ changed, affected, plan, tracked, ws, grep }) {
  const set = new Set(changed);
  const suiteOf = (f) =>
    ws.filter((p) => f.startsWith(`${p.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
  const importers = new Map();
  const unsure = [];
  for (const f of new Set([...tracked, ...changed])) {
    if (!SOURCE.test(f) || f.startsWith(".repos/") || !fs.existsSync(f)) continue;
    const found = importsOf(f, ws, set);
    if (found === null) unsure.push(f); // may import a changed file: as if it did
    for (const g of found ?? []) importers.set(g, [...(importers.get(g) ?? []), f]);
  }
  const testsOf = (f) => (importers.get(f) ?? []).filter((g) => TEST.test(g));
  const barrel = (f) => /^index\.[cm]?[jt]sx?$/.test(path.basename(f));
  const narrow = (f, limit) => !barrel(f) && testsOf(f).length <= limit;

  const chosen = new Set(changed.filter((f) => TEST.test(f) && fs.existsSync(f)));
  const whole = new Set();
  const between = new Set();
  const reach = (f) => {
    if (TEST.test(f)) chosen.add(f);
    else between.add(f);
  };
  unsure.forEach(reach);

  const read = changed.filter((f) => !TEST.test(f) && !CATALOG.test(f));
  const names = [...new Set(read.map((f) => path.basename(f)))].flatMap((n) => ["-e", n]);
  const naming = (names.length > 0 ? grep(["-F", ...names]) : [])
    .filter((g) => TEST.test(g))
    .map((g) => [g, fs.readFileSync(g, "utf8").replace(IMPORTS, "")]);
  for (const f of read) {
    const own = suiteOf(f);
    // Read by its path: a script, a fixture, a source file whose text a test checks.
    const readers = naming.filter(
      ([g, text]) =>
        text.includes(path.basename(f)) && reads(text, g, f, !SOURCE.test(f) || suiteOf(g) === own),
    );
    readers.forEach(([g]) => chosen.add(g));
    if (CONFIG.test(f)) {
      if (own) whole.add(own.name);
    } else if (narrow(f, BROAD)) {
      (importers.get(f) ?? []).forEach(reach);
    } else if (own && SUPPORT.test(f)) whole.add(own.name); // what most of its tests run on
    if (own && !SOURCE.test(f) && !importers.has(f) && !readers.some(([g]) => suiteOf(g) === own))
      whole.add(own.name);
  }
  for (const f of between) if (narrow(f, BETWEEN)) testsOf(f).forEach((g) => chosen.add(g));

  // Named after a changed file or one that imports it: foo.ts has foo.test.ts and foo.logic.test.ts.
  const sources = changed.filter((f) => SOURCE.test(f));
  const over = sources.flatMap((f) => (narrow(f, BROAD) ? (importers.get(f) ?? []) : []));
  const stems = new Set(
    [...sources, ...over.filter((f) => !barrel(f))].map((f) => f.replace(SOURCE, "")),
  );
  for (const f of tracked) {
    if (!TEST.test(f) || !fs.existsSync(f)) continue;
    const parts = path.basename(f).replace(TEST, "").split(".");
    if (parts.some((_, i) => stems.has(`${path.dirname(f)}/${parts.slice(0, i + 1).join(".")}`)))
      chosen.add(f);
  }

  // A suite in neither list has a changed file in its setup or config.
  const scanned = new Set(plan.mention);
  for (const f of grep(["-E", "-e", SCANNING]))
    if (TEST.test(f) && suiteOf(f)?.name !== "t3" && scanned.has(suiteOf(f)?.name)) chosen.add(f);
  const suites = new Map();
  for (const p of ws) {
    if (!affected.has(p.name)) continue;
    const all =
      affected.size === ws.length ||
      whole.has(p.name) ||
      !(scanned.has(p.name) || plan.related.includes(p.name));
    suites.set(p.name, all ? ["all"] : []);
  }
  for (const f of [...chosen].sort()) suites.get(suiteOf(f)?.name)?.push(f);
  return suites;
}

module.exports = { manifests, near };

if (require.main === module) {
  const changed = lines(fs.readFileSync(0, "utf8"));
  if (process.argv[2] === "manifests") {
    const base = process.env.AVALON_BASE;
    const show = (f) => execFileSync("git", ["show", `${base}:./${f}`], { encoding: "utf8" });
    console.log(
      [...new Set(manifests(changed, show, (f) => fs.readFileSync(f, "utf8")))].join("\n"),
    );
  } else {
    const c = require("../.github/scripts/ci-changes.cjs");
    const ws = c.readWorkspace();
    const git = (args) => {
      const r = spawnSync("git", ["-c", "core.quotepath=false", ...args], {
        encoding: "utf8",
        maxBuffer: 1 << 28,
      });
      if (r.status > (args[0] === "grep" ? 1 : 0) || r.error)
        throw new Error(`git ${args[0]} failed: ${r.error ?? r.stderr}`);
      return lines(r.stdout);
    };
    const suites = near({
      changed,
      affected: new Set(c.decide(changed, ws, false).affected),
      plan: classify(changed, ws, c.decide, setupFiles(process.cwd(), ws)),
      tracked: git(["ls-files", "--cached", "--others", "--exclude-standard", "--", "."]),
      ws,
      grep: (args) => git(["grep", "-l", "--untracked", ...args, "--", ".", ":!.repos"]),
    });
    for (const [name, tests] of suites) console.log([name, ...tests].join("\t"));
  }
}
