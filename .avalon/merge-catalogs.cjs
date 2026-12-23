// `node .avalon/merge-catalogs.cjs`, during a `git merge`: merges the translation catalogs left in
// conflict by key, as branches that each add a text clash in all 11 languages (7 of 14 real
// conflicts of 2026-12). Where both sides changed a message, ours stays, theirs is printed, and the
// file stays unmerged in git until someone adds it.
"use strict";
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const { isDeepStrictEqual: same } = require("util");

// Ours in our order, with what theirs added after the key it follows there.
function merge(base, ours, theirs) {
  const clashes = [];
  const kept = new Map();
  for (const [key, mine] of Object.entries(ours)) {
    const [was, other] = [base[key], theirs[key]];
    const clash = !same(mine, other) && !same(was, other) && !same(was, mine);
    if (clash) clashes.push(key);
    const value = clash || same(was, other) ? mine : other;
    if (value !== undefined) kept.set(key, value);
  }
  const after = new Map();
  let last;
  for (const [key, other] of Object.entries(theirs)) {
    if (kept.has(key)) last = key;
    else if (!(key in ours) && !same(base[key], other)) {
      if (key in base) clashes.push(key); // changed there, deleted here
      after.set(last, [...(after.get(last) ?? []), [key, other]]);
    }
  }
  const merged = [...(after.get(undefined) ?? [])];
  for (const entry of kept) merged.push(entry, ...(after.get(entry[0]) ?? []));
  return { merged: Object.fromEntries(merged), clashes };
}

module.exports = { merge };

if (require.main === module) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const files = git("diff", "--relative", "--name-only", "--diff-filter=U", "-z")
    .split("\0")
    .filter((f) => /\/i18n\/translations\/[^/]+\.json$/.test(f));
  const written = [];
  const done = files.filter((file) => {
    const side = (n) => {
      try {
        return JSON.parse(git("show", `:${n}:./${file}`));
      } catch {
        return n === 1 ? {} : null; // both sides added the file, or one deleted it
      }
    };
    const [base, ours, theirs] = [1, 2, 3].map(side);
    if (!ours || !theirs) {
      console.error(`${file}: deleted on one side`);
      return false;
    }
    const { merged, clashes } = merge(base, ours, theirs);
    for (const key of clashes)
      console.error(`${file}: both changed ${key}; theirs: ${JSON.stringify(theirs[key])}`);
    // Without markers an earlier run, or since then someone's hand, has settled it.
    if (/^<{7} /m.test(fs.readFileSync(file, "utf8")))
      fs.writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`);
    written.push(file);
    return clashes.length === 0;
  });
  const fmt = ["fmt", ...written];
  if (
    written.length > 0 &&
    spawnSync("vp", fmt, { stdio: ["ignore", "ignore", "inherit"] }).status
  ) {
    console.error(
      "vp fmt failed: resolve vite.config.ts and package.json first, then run this again",
    );
    process.exit(1);
  }
  if (done.length > 0) git("add", "--", ...done);
  if (done.length < files.length) process.exitCode = 1;
  console.log(
    `${done.length} of ${files.length} conflicted catalogs merged; next: vp run i18n:check`,
  );
}
