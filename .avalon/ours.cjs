// What is ours: the files that differ from the official source (.avalon/ours, written by
// .avalon/ours-update at .avalon/upstream.rev) and every file changed since that list was
// committed. The list is trusted only for the upstream revision it names.
// usage (in the project): node .avalon/ours.cjs valid | files | tests <dir> | filter < paths
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { IMPORTS, resolve, exportedFile } = require("./narrow.cjs");

const git = (args) =>
  execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  });
const lines = (text) => text.split("\n").filter(Boolean);

// The set of our files relative to the project, or null when it cannot be told.
function oursSet() {
  try {
    const [head, ...listed] = lines(fs.readFileSync(".avalon/ours", "utf8"));
    const rev = fs.readFileSync(".avalon/upstream.rev", "utf8").trim();
    if (head !== `# upstream ${rev}`) return null;
    const set = new Set(listed);
    const since = git(["log", "-1", "--format=%H", "--", ".avalon/ours"]).trim() || "HEAD";
    // A shallow clone cuts the history at its boundary: a list written there looks as if it
    // came with every file, and what changed after it may be out of reach.
    const shallow = git(["rev-parse", "--git-path", "shallow"]).trim();
    if (fs.existsSync(shallow) && fs.readFileSync(shallow, "utf8").split("\n").includes(since))
      return null;
    for (const f of lines(
      git(["diff", "--name-only", "--no-renames", "--relative", since, "--", "."]),
    ))
      set.add(f);
    for (const f of lines(git(["ls-files", "--others", "--exclude-standard", "--", "."])))
      set.add(f);
    return set;
  } catch {
    return null;
  }
}

const existing = (set) => [...set].filter((f) => fs.existsSync(f)).sort();

const TEST = /\.test\.[cm]?[jt]sx?$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
// They walk the tree or run tools over it, so no import or name links them to a change. Not the
// server's, which walk temporary folders: 17 files, seven minutes of tests, whatever had changed.
const SCANNING =
  "readdir|globSync|fast-glob|\\.glob\\(|import\\.meta\\.glob|ls-files|opendir|\\bwalk\\w*\\(";
// A file of ours imported directly by more tests than this is shared by nearly the whole
// suite, like a barrel (`index.ts`): its importers test the official code, not our change.
// Direct test importers at 06d91822: 1105 (contracts/src/index.ts), 109, 98, 80, 66, then 44
// (web composerDraftStore.ts), 40 (contracts/src/settings.ts), 39 and fewer.
const BROAD = 50;

const manifests = new Map();
const manifest = (dir) => {
  const file = path.resolve(dir, "package.json"); // the tests change directory
  if (!manifests.has(file)) {
    try {
      manifests.set(file, JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      manifests.set(file, null);
    }
  }
  return manifests.get(file);
};

// The files `file` imports directly, relative to the project, or null when an import that
// may reach a file of ours cannot be followed.
function importsOf(file, ws, set) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const found = new Set();
  const ours = (prefix) => [...set].some((f) => f.startsWith(prefix));
  const owner = ws
    .filter((p) => file.startsWith(`${p.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0];
  for (const m of text.matchAll(IMPORTS)) {
    if (m[1]) continue; // types only: nothing of it runs
    const spec = m[2].replace(/\?.*$/, "");
    if (spec.startsWith(".") || spec.startsWith("~/")) {
      const base = spec.startsWith(".")
        ? path.join(path.dirname(file), spec)
        : path.join("apps/web/src", spec.slice(2)); // the `~` alias of the vite configs
      const target = resolve(base);
      if (target) found.add(path.normalize(target));
      // A path that names no file is ours only as a file ours lists and the tree lacks.
      else if (ours(`${base}.`) || ours(`${base}/index.`)) return null;
      continue;
    }
    if (spec.startsWith("#")) {
      // Subpath imports resolve through the package's own map; without one, to nothing.
      const own = owner && manifest(owner.dir);
      if (!own || own.imports !== undefined) return null;
      continue;
    }
    if (/^~|^@\//.test(spec)) return null; // an alias no config here defines
    const p = ws.find((p) => spec === p.name || spec.startsWith(`${p.name}/`));
    if (!p) continue; // a dependency from the registry
    const target = exportedFile(".", p.dir, p.name, spec);
    if (target) {
      found.add(path.normalize(target));
      continue;
    }
    // An exports map of plain paths that does not list the subpath makes it unimportable.
    const exports = manifest(p.dir)?.exports;
    const listed =
      exports && Object.keys(exports).every((k) => k.startsWith(".") && !k.includes("*"));
    if (!listed || exports["." + spec.slice(p.name.length)] !== undefined) {
      if (ours(`${p.dir}/`)) return null;
    }
  }
  return found;
}

// The tests of ours under `dir`: ours, the official tests named after a file of ours beside it
// (`x.test.ts`, `x.logic.test.ts` for `x.ts`), importing one that is not broad (a vite config is
// broad: the owner, 2026-12-10) or SCANNING. Null, for the whole suite, when a test's imports
// cannot be followed. `tracked`: the project's files.
function testsOf(set, dir, tracked, ws) {
  const sources = new Set();
  for (const f of set) if (SOURCE.test(f) && !TEST.test(f)) sources.add(f.replace(SOURCE, ""));
  const namedAfterOurs = (f) => {
    const [dirname, name] = [path.dirname(f), path.basename(f).replace(TEST, "")];
    const parts = name.split(".");
    return parts.some((_, i) => sources.has(`${dirname}/${parts.slice(0, i + 1).join(".")}`));
  };
  const tests = [...new Set([...tracked, ...set])].filter(
    (f) => TEST.test(f) && !f.startsWith(".repos/") && fs.existsSync(f),
  );
  const imports = new Map(tests.map((f) => [f, importsOf(f, ws, set)]));
  const importers = new Map();
  for (const found of imports.values())
    for (const f of found ?? []) if (set.has(f)) importers.set(f, (importers.get(f) ?? 0) + 1);
  const narrow = (f) =>
    importers.get(f) <= BROAD && !/^index\.[cm]?[jt]sx?$/.test(path.basename(f));
  const scanning = new RegExp(SCANNING);
  const chosen = [];
  for (const f of tests) {
    if (!f.startsWith(`${dir}/`)) continue;
    if (set.has(f) || namedAfterOurs(f)) chosen.push(f);
    else if (imports.get(f) === null) return null;
    else if ([...imports.get(f)].some((g) => set.has(g) && narrow(g))) chosen.push(f);
    else if (dir !== "apps/server" && scanning.test(fs.readFileSync(f, "utf8"))) chosen.push(f);
  }
  return chosen.sort();
}

module.exports = { oursSet, existing, testsOf, importsOf, SCANNING };

if (require.main === module) {
  const set = oursSet();
  const [cmd] = process.argv.slice(2);
  if (cmd === "valid") process.exit(set ? 0 : 1);
  if (!set) process.exit(1);
  if (cmd === "files") console.log(existing(set).join("\n"));
  if (cmd === "tests") {
    const dir = process.argv[3].replace(/\/$/, "");
    const ws = require("../.github/scripts/ci-changes.cjs").readWorkspace();
    const tests = testsOf(set, dir, lines(git(["ls-files", "--", "."])), ws);
    if (!tests) process.exit(2); // the suite runs in full
    console.log(tests.join("\n"));
  }
  if (cmd === "filter") {
    for (const f of lines(fs.readFileSync(0, "utf8"))) if (set.has(f)) console.log(f);
  }
}
