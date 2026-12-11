// Whether a whole-repository step can tell a change from none. `.avalon/ci` skips the
// step when this exits 1. Exit 0 runs it, and so does anything not understood.
// usage: node .avalon/narrow-steps.cjs knip|i18n < changed paths (relative to the project)
// env AVALON_BASE: the commit the changes are measured from.
"use strict";
const fs = require("fs");
const { execFileSync } = require("child_process");

const SOURCE = /\.([cm]?[jt]sx?)$/;
// A config can name entry files, plugins and setup that decide what a tool reads.
// scripts/knip-*.ts are knip's own check and preprocessor.
const CONFIG =
  /(^|\/)[^/]*\.config\.[cm]?[jt]s$|(^|\/)vite\/|(^|\/)[^/]*setup[^/]*\.[cm]?[jt]sx?$|(^|\/)scripts\/knip-[^/]*\.ts$/;

const show = (rev, file) => {
  try {
    return execFileSync("git", ["show", `${rev}:./${file}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  } catch {
    return null; // absent in that revision
  }
};
const now = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

// Everything knip reads of a file: its imports and re-exports, its exports (a const in
// full, since the schema check types its value), dynamic loads and the tags that exempt
// an export. The rest is bodies, which change no unused file, dependency or export.
const OPENERS = /[{([]/g;
const CLOSERS = /[})\]]/g;
const TOUCHES =
  /\b(?:import|export|require|vi\.mock|vi\.doMock|vi\.importActual|new URL)\b|@(?:public|internal|beta|alias|lintignore|knip)\b/;
// Knip counts a namespace import's members: any use of one of a local module is surface.
const LOCAL_NAMESPACE =
  /\bimport\s+(?:type\s+)?\*\s+as\s+(\w+)\s+from\s*["'](?:\.|@t3tools\/|~|#)/g;
function moduleSurface(text) {
  const lines = text.split("\n");
  const out = [];
  const names = [...text.matchAll(LOCAL_NAMESPACE)].map((m) => m[1]);
  const uses = names.length ? new RegExp(`\\b(?:${names.join("|")})\\b`) : null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!TOUCHES.test(line) && !uses?.test(line)) continue;
    out.push(line.trim());
    // Statements that run over several lines run to the balance of their brackets, and
    // for a const to its `;`. A function, class or type declaration is its first line.
    if (
      /^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function|class|abstract|interface|type|enum)\b/.test(
        line,
      )
    ) {
      continue;
    }
    let depth = 0;
    let j = i;
    const whole = /^\s*export\s+(?:declare\s+)?(?:const|let|var)\b|^\s*export\s+default\b/.test(
      line,
    );
    for (;;) {
      const l = lines[j];
      depth += (l.match(OPENERS) ?? []).length - (l.match(CLOSERS) ?? []).length;
      if (j > i) out.push(l.trim());
      if (depth <= 0 && (!whole || /;\s*$/.test(l))) break;
      if (++j >= lines.length) break;
    }
    i = j;
  }
  return out.join("\n");
}

const GT = /["'](?:gt|gt-[\w./-]+|generaltranslation[\w./-]*|@generaltranslation\/[\w./-]+)["']/;

const decide = {
  // knip: unused files, dependencies and exports follow from imports, exports and config.
  knip(file, base) {
    if (!SOURCE.test(file) || CONFIG.test(file)) return true;
    const [before, after] = [show(base, file), now(file)];
    if (before === null || after === null) return true; // added, deleted or renamed
    return moduleSurface(before) !== moduleSurface(after);
  },
  // i18n: the catalogs list the messages of files that import the translation library.
  i18n(file, base) {
    if (!SOURCE.test(file)) return true;
    const [before, after] = [show(base, file), now(file)];
    if (before === null || after === null) return GT.test(before ?? after ?? "x");
    return before !== after && (GT.test(before) || GT.test(after));
  },
};

module.exports = { moduleSurface, decide };

if (require.main === module) {
  const step = process.argv[2];
  const base = process.env.AVALON_BASE;
  const files = fs.readFileSync(0, "utf8").split("\n").filter(Boolean);
  if (!decide[step] || !base) process.exit(0);
  try {
    process.exit(files.some((f) => decide[step](f, base)) ? 0 : 1);
  } catch {
    process.exit(0);
  }
}
