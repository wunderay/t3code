"use strict";
// Not joined, the official merge of 2026-12-22 (3,660 commits, made in Avalon) would have
// conflicted again in the public copy unless someone remembered to join it by hand.
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("a publish holding an official merge made in Avalon: its history is joined, the next merge is clean", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fork-sync-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_SYSTEM: os.devNull,
    GITHUB_STEP_SUMMARY: path.join(root, "summary"),
    UPSTREAM_URL: path.join(root, "official"),
  };
  const run = (dir, command, ...args) =>
    execFileSync(command, args, { cwd: path.join(root, dir), env, encoding: "utf8" }).trim();
  const commit = (dir, files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, dir, name)), { recursive: true });
      fs.writeFileSync(path.join(root, dir, name), text);
    }
    run(dir, "git", "add", "-A");
    run(dir, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c");
    return run(dir, "git", "rev-parse", "HEAD");
  };
  const sync = () => {
    run("fork", "bash", path.join(__dirname, "fork-upstream-sync.sh"));
    return run("fork", "git", "rev-parse", "origin/main");
  };
  for (const dir of ["official", "fork"]) {
    fs.mkdirSync(path.join(root, dir));
    run(dir, "git", "init", "-q", "-b", "main");
  }
  run(".", "git", "init", "-q", "--bare", "public");
  run("fork", "git", "remote", "add", "origin", path.join(root, "public"));
  const official = (files) => commit("official", files);
  const publish = (files) => {
    commit("fork", files);
    run("fork", "git", "push", "-q", "origin", "main");
  };

  // The first publish: the files of an official commit, without its history.
  const first = official({ a: "1\n", b: "1\n" });
  publish({ a: "1\n", b: "1\n", ours: "x\n", ".avalon/upstream.rev": `${first}\n` });
  const second = official({ a: "2\n" });
  sync();
  assert.strictEqual(run("fork", "git", "show", "origin/main:.avalon/upstream.rev"), second);

  // An official merge made in Avalon, its conflict in `a` resolved there.
  const third = official({ a: "3\n" });
  publish({ a: "3 and ours\n", ".avalon/upstream.rev": `${third}\n` });
  const fourth = official({ b: "4\n" });
  const main = sync();
  run("fork", "git", "merge-base", "--is-ancestor", fourth, main);
  assert.strictEqual(run("fork", "git", "show", `${main}:a`), "3 and ours");
  assert.strictEqual(run("fork", "git", "show", `${main}:b`), "4");
  assert.strictEqual(run("fork", "git", "show", `${main}:.avalon/upstream.rev`), fourth);
});
