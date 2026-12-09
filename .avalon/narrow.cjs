// Which test suites `.avalon/ci` may narrow to `vitest related` on the changed files.
// stdin: changed paths, one per line, relative to the project. stdout: the suites'
// names, or nothing when every affected suite must run in full.
"use strict";
const fs = require("fs");
const path = require("path");

const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
// TypeScript's ESM imports name the emitted `.js` of a `.ts` file.
const resolve = (base) =>
  [
    ...EXTENSIONS.map((e) => base + e),
    base.replace(/\.([cm]?)js$/, ".$1ts"),
    base.replace(/\.js$/, ".tsx"),
    path.join(base, "index.ts"),
  ].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());

// Per suite, the files its setupFiles and globalSetup run and the workspace packages
// they import: `related` follows test imports only, so it misses changes there. Null
// when an entry is computed or an import cannot be followed.
function setupFiles(root, ws) {
  const dirOf = new Map(ws.map((p) => [p.name, p.dir]));
  let certain = true;
  const reach = (start) => {
    const files = new Set();
    const dirs = new Set();
    const visit = (file) => {
      if (!file) return void (certain = false);
      if (files.has(file)) return;
      files.add(file);
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(
        /\b(?:import|export)(\s+type\b)?(?:[^;"'`]*?\bfrom\s*|\s*\(?\s*)["']([^"']+)["']/g,
      )) {
        if (m[1]) continue; // types only: nothing of it runs
        const spec = m[2];
        if (spec.startsWith(".")) visit(resolve(path.resolve(path.dirname(file), spec)));
        else if (/^[~#]|^@\//.test(spec)) certain = false;
        else {
          const name = [...dirOf.keys()].find((n) => spec === n || spec.startsWith(`${n}/`));
          if (name) dirs.add(`${dirOf.get(name)}/`);
        }
      }
    };
    start.forEach(visit);
    return { files: new Set([...files].map((f) => path.relative(root, f))), dirs: [...dirs] };
  };
  const bySuite = new Map();
  for (const dir of [".", ...ws.map((p) => p.dir)]) {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if (!/^vite(st)?\.config\.[cm]?[jt]s$/.test(name)) continue;
      const text = fs.readFileSync(path.join(root, dir, name), "utf8");
      const keys = text.match(/\b(?:setupFiles|globalSetup)\b/g) ?? [];
      const entries = [
        ...text.matchAll(/\b(?:setupFiles|globalSetup)\s*:\s*(\[[^\]]*\]|["'][^"']+["'])/g),
      ];
      if (entries.length !== keys.length) certain = false;
      const start = [];
      for (const m of entries) {
        const rest = m[1]
          .replace(/["'][^"']+["']/g, "")
          .replace(/NodeURL\.fileURLToPath|new URL|import\.meta\.url/g, "");
        if (!/^[\s,[\]()]*$/.test(rest)) certain = false;
        for (const s of m[1].matchAll(/["']([^"']+)["']/g)) {
          start.push(resolve(path.resolve(root, dir, s[1])));
        }
      }
      // The root config's setup runs for every suite that extends it.
      const suites = dir === "." ? ws : ws.filter((p) => p.dir === dir);
      const reached = reach(start);
      for (const p of suites) {
        const own = bySuite.get(p.name) ?? { files: new Set(), dirs: [] };
        reached.files.forEach((f) => own.files.add(f));
        own.dirs.push(...reached.dirs);
        bySuite.set(p.name, own);
      }
    }
  }
  return certain ? bySuite : null;
}

// A suite is narrowed only when every changed file reaches it through its declared
// dependencies: its own package's files may be read or spawned without an import, and
// what its setup reaches runs before every test.
function narrow(files, ws, decide, setup) {
  if (setup === null) return [];
  const owner = (f) =>
    ws.filter((p) => f.startsWith(`${p.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
  const dependents = (p) => {
    const found = new Set([p.name]);
    for (let grew = true; grew;) {
      grew = false;
      for (const q of ws) {
        if (found.has(q.name) || !q.deps.some((d) => found.has(d))) continue;
        found.add(q.name);
        grew = true;
      }
    }
    return found;
  };
  const names = new Set(ws.map((p) => p.name));
  for (const f of files) {
    const own = owner(f);
    const through = own ? dependents(own) : new Set();
    if (own) names.delete(own.name);
    for (const name of decide([f], ws, false).affected) if (!through.has(name)) names.delete(name);
    for (const [name, s] of setup) {
      if (s.files.has(f) || s.dirs.some((d) => f.startsWith(d))) names.delete(name);
    }
  }
  return [...names];
}

module.exports = { setupFiles, narrow };

if (require.main === module) {
  const c = require("../.github/scripts/ci-changes.cjs");
  const ws = c.readWorkspace();
  const files = fs.readFileSync(0, "utf8").split("\n").filter(Boolean);
  console.log(narrow(files, ws, c.decide, setupFiles(process.cwd(), ws)).join(" "));
}
