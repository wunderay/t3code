"use strict";
// tar_keeping_links in .avalon/ci: the cloud's tar wrapper unpacked an archive's outward link
// as a file and failed AcpRegistrySupport.test.ts (2026-12-10); Git Bash on Windows has no
// tar that keeps one.
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const ci = fs.readFileSync(path.join(__dirname, "ci"), "utf8");
const fn = ci.match(/^tar_keeping_links\(\) \{\n[\s\S]*?\n\}\n/m)[0];

// Stand-in tars: "keeps" packs the link's target and makes the link again, "drops" fails.
const KEEPS = `#!/usr/bin/env bash
if [ "$1" = -czf ]; then printf '%s\\t%s' "$5" "$(readlink "$4/$5")" > "$2"
else IFS=$'\\t' read -r name target < "$2"; ln -s "$target" "$4/$name"; fi
`;
const DROPS = "#!/usr/bin/env bash\nexit 1\n";
// The cloud's wrapper: succeeds, but unpacks the link as a plain file.
const FLATTENS = `#!/usr/bin/env bash
if [ "$1" = -czf ]; then printf '%s' "$5" > "$2"; else printf x > "$4/$(cat "$2")"; fi
`;
// Git Bash on Windows copies where `ln -s` should link: no tar there can keep a link.
const links = spawnSync("bash", [
  "-c",
  'd=$(mktemp -d); ln -s x "$d/l"; [ -L "$d/l" ]; s=$?; rm -rf "$d"; exit $s',
]);
const withLinks = { skip: links.status !== 0 && "this bash makes no real symlink" };

// Runs the probe with PATH's tar and the two fixed fallbacks replaced by stand-ins.
function probe(onPath, second, third) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-tar-"));
  const tar = (name, text) => {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "tar"), text, { mode: 0o755 });
    return path.join(dir, name, "tar");
  };
  tar("path", onPath);
  const fallbacks = `${tar("second", second)} ${tar("third", third)}`;
  assert.ok(fn.includes("/usr/bin/tar /bin/tar"));
  const script = `${fn.replace("/usr/bin/tar /bin/tar", fallbacks)}tar_keeping_links`;
  const run = spawnSync("bash", ["-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}/path:${process.env.PATH}` },
  });
  assert.strictEqual(run.status, 0, run.stderr);
  return { dir, out: run.stdout.trim(), err: run.stderr };
}

test("ci tar: PATH's tar keeps the link: nothing to change", withLinks, () => {
  const { out, err } = probe(KEEPS, DROPS, DROPS);
  assert.deepStrictEqual([out, err], ["", ""]);
});

test("ci tar: PATH's tar drops it: a fallback that keeps it goes first", withLinks, () => {
  const { dir, out } = probe(DROPS, DROPS, KEEPS);
  assert.strictEqual(out, path.join(fs.realpathSync(dir), ".tools/tar"));
  assert.strictEqual(fs.readlinkSync(path.join(out, "tar")), path.join(dir, "third/tar"));
});

test(
  "ci tar: PATH's tar exits 0 but flattens the link: a fallback that keeps it goes first",
  withLinks,
  () => {
    const { dir, out } = probe(FLATTENS, DROPS, KEEPS);
    assert.strictEqual(out, path.join(fs.realpathSync(dir), ".tools/tar"));
    assert.strictEqual(fs.readlinkSync(path.join(out, "tar")), path.join(dir, "third/tar"));
  },
);

test("ci tar: no tar keeps it: a warning, and PATH's tar", () => {
  const { out, err } = probe(DROPS, DROPS, DROPS);
  assert.strictEqual(out, "");
  assert.match(err, /warning: no tar here keeps/);
});
