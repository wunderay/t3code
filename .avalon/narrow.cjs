// Which test suites a change may run in part, for near.cjs: not those whose setup or vite
// config runs a changed file.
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

// An import, export-from or dynamic import of a quoted specifier; group 1 marks types only.
const IMPORTS = /\b(?:import|export)(\s+type\b)?(?:[^;"'`]*?\bfrom\s*|\s*\(?\s*)["']([^"']+)["']/g;

// The file a workspace package's exports map gives for `spec`, or undefined.
function exportedFile(root, dir, name, spec) {
  try {
    const { exports } = JSON.parse(fs.readFileSync(path.join(root, dir, "package.json"), "utf8"));
    let entry = exports?.["." + spec.slice(name.length)];
    if (entry && typeof entry === "object") entry = entry.import ?? entry.default ?? entry.types;
    if (typeof entry !== "string") return undefined;
    const file = path.join(root, dir, entry);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

// Per suite, the files its setupFiles and globalSetup run and the workspace packages
// they import: near.cjs follows test imports only, so it misses changes there. Null
// when an entry is computed or an import cannot be followed.
function setupFiles(root, ws) {
  const dirOf = new Map(ws.map((p) => [p.name, p.dir]));
  let certain = true;
  const reach = (start, own) => {
    const files = new Set();
    const dirs = new Set();
    const visit = (file) => {
      if (!file) return void (own.certain = false);
      if (files.has(file)) return;
      files.add(file);
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(IMPORTS)) {
        if (m[1]) continue; // types only: nothing of it runs
        const spec = m[2];
        if (spec.startsWith(".")) visit(resolve(path.resolve(path.dirname(file), spec)));
        else if (/^[~#]|^@\//.test(spec)) own.certain = false;
        else {
          const name = [...dirOf.keys()].find((n) => spec === n || spec.startsWith(`${n}/`));
          if (!name) continue;
          // One file of the package, when its exports map says which.
          const target = exportedFile(root, dirOf.get(name), name, spec);
          if (target) visit(target);
          else dirs.add(`${dirOf.get(name)}/`);
        }
      }
    };
    start.forEach(visit);
    return { files: new Set([...files].map((f) => path.relative(root, f))), dirs: [...dirs] };
  };
  // Setup runs before every test; what the config itself imports shapes every test too.
  const reachSetup = (start) => {
    const own = { certain: true };
    const r = reach(start, own);
    if (!own.certain) certain = false;
    return r;
  };
  const reachConfig = (file) => {
    const own = { certain: true };
    const r = reach([file], own);
    return { files: r.files, dirs: r.dirs, unsure: !own.certain };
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
      const reached = reachSetup(start);
      const config = reachConfig(path.join(root, dir, name));
      config.files.delete(path.join(dir, name));
      for (const p of suites) {
        const own = bySuite.get(p.name) ?? { files: new Set(), dirs: [], unsure: false };
        reached.files.forEach((f) => own.files.add(f));
        config.files.forEach((f) => own.files.add(f));
        own.unsure ||= config.unsure;
        own.dirs.push(...reached.dirs, ...config.dirs);
        bySuite.set(p.name, own);
      }
    }
  }
  return certain ? bySuite : null;
}

// `related`: every changed file arrives through the suite's declared dependencies.
// `mention`: one is the suite's own or read without a dependency. Neither: the suite's
// setup or config runs a changed file, so it runs in full.
function classify(files, ws, decide, setup) {
  if (setup === null) return { related: [], mention: [] };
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
  const related = new Set(ws.map((p) => p.name));
  const mention = new Set();
  const full = new Set();
  for (const [name, s] of setup) if (s.unsure) full.add(name);
  for (const f of files) {
    const own = owner(f);
    const through = own ? dependents(own) : new Set();
    if (own) mention.add(own.name);
    for (const name of decide([f], ws, false).affected) if (!through.has(name)) mention.add(name);
    for (const [name, s] of setup) {
      if (s.files.has(f) || s.dirs.some((d) => f.startsWith(d))) full.add(name);
    }
  }
  for (const name of mention) related.delete(name);
  for (const name of full) {
    related.delete(name);
    mention.delete(name);
  }
  return { related: [...related], mention: [...mention] };
}

module.exports = { IMPORTS, resolve, exportedFile, setupFiles, classify };
