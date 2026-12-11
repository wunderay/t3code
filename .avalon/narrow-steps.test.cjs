"use strict";
const assert = require("node:assert");
const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { moduleSurface, decide } = require("./narrow-steps.cjs");

const same = (a, b) => assert.strictEqual(moduleSurface(a), moduleSurface(b));
const differ = (a, b) => assert.notStrictEqual(moduleSurface(a), moduleSurface(b));

test("a change in a body leaves what knip reads alone", () => {
  same(
    'import { a } from "./a";\nexport function f() {\n  return a + 1;\n}\nconst h = () => 2;\n',
    'import { a } from "./a";\nexport function f() {\n  return a + 2;\n}\nconst h = () => 3;\n',
  );
});

test("an import, export or dynamic load that changes is seen, however it is written", () => {
  const base = 'import {\n  a,\n  b,\n} from "./a";\nexport { a };\nexport function f() {}\n';
  differ(base, base.replace("  b,\n", ""));
  differ(base, base.replace("export { a };", "export { a, b };"));
  differ(base, base.replace("export function f()", "export function g()"));
  differ(base, `${base}const m = await import("./m");\n`);
  differ(base, `${base}export * from "./z";\n`);
  differ(base, `${base}/** @public */\n`);
});

test("an exported const counts in full: its value decides if it is a schema", () => {
  const a = "export const S = Schema.Struct({\n  x: Schema.String,\n});\nconst y = 1;\n";
  differ(a, a.replace("Schema.String", "Schema.Number"));
  same(a, a.replace("const y = 1", "const y = 2"));
});

test("a use of a local module's namespace is surface, one of a package's is not", () => {
  const head = 'import * as Local from "./local";\nimport * as Effect from "effect/Effect";\n';
  differ(`${head}const a = Local.used();\n`, `${head}const a = 1;\n`);
  same(`${head}const a = Effect.gen(1);\n`, `${head}const a = Effect.gen(2);\n`);
});

// decide.<step>(file, base) reads the base revision with git and the file on disk.
function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "steps-"));
  const git = (...a) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...a], { cwd: root });
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  };
  for (const [f, text] of Object.entries(files)) write(f, text);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const ask = (step, file) => {
    const before = process.cwd();
    process.chdir(root);
    try {
      return decide[step](file, base);
    } finally {
      process.chdir(before);
    }
  };
  return { write, ask, root };
}

test("knip runs for a new or deleted file, a config, a non-source file or a surface change", () => {
  const r = repo({
    "a.ts": 'import { x } from "./b";\nexport function f() {\n  return x;\n}\n',
    "b.ts": "export const x = 1;\n",
    "vite.config.ts": "export default {};\n",
    "data.json": "{}\n",
    "scripts/knip-check.ts": "const a = 1;\n",
  });
  r.write("c.ts", "export const c = 1;\n");
  assert.strictEqual(r.ask("knip", "c.ts"), true);
  fs.rmSync(path.join(r.root, "b.ts"));
  assert.strictEqual(r.ask("knip", "b.ts"), true);
  r.write("vite.config.ts", "export default { a: 1 };\n");
  assert.strictEqual(r.ask("knip", "vite.config.ts"), true);
  r.write("scripts/knip-check.ts", "const a = 2;\n");
  assert.strictEqual(r.ask("knip", "scripts/knip-check.ts"), true);
  r.write("data.json", '{"a":1}\n');
  assert.strictEqual(r.ask("knip", "data.json"), true);
  r.write("a.ts", 'import { y } from "./b";\nexport function f() {\n  return y;\n}\n');
  assert.strictEqual(r.ask("knip", "a.ts"), true);
  r.write("a.ts", 'import { x } from "./b";\nexport function f() {\n  return x + 1;\n}\n');
  assert.strictEqual(r.ask("knip", "a.ts"), false);
});

test("i18n runs for a file importing the translation library, and for what it cannot read", () => {
  const r = repo({
    "m.ts": 'import { msg } from "gt-react";\nexport const a = msg("a");\n',
    "p.ts": "export const a = 1;\n",
    "t.json": "{}\n",
  });
  r.write("m.ts", 'import { msg } from "gt-react";\nexport const a = msg("b");\n');
  assert.strictEqual(r.ask("i18n", "m.ts"), true);
  r.write("p.ts", "export const a = 2;\n");
  assert.strictEqual(r.ask("i18n", "p.ts"), false);
  r.write("t.json", '{"a":1}\n');
  assert.strictEqual(r.ask("i18n", "t.json"), true);
  r.write("n.ts", 'import { msg } from "gt-i18n";\nexport const a = msg("a");\n');
  assert.strictEqual(r.ask("i18n", "n.ts"), true);
  fs.rmSync(path.join(r.root, "m.ts"));
  assert.strictEqual(r.ask("i18n", "m.ts"), true);
});
