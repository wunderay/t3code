"use strict";
const assert = require("node:assert");
const { test } = require("node:test");
const { merge } = require("./merge-catalogs.cjs");

test("catalogs: both sides' keys, each beside its neighbour, whatever the lines did", () => {
  const base = { a: "A", b: "B", c: ["C", ["x"]], gone: "G", old: "O" };
  const ours = { a: "A", mine: "M", b: "B", c: ["C", ["x"]], old: "O" };
  const theirs = { first: "F", a: "A2", b: "B", new: "N", next: "N2", c: ["C", ["x"]], gone: "G" };
  const { merged, clashes } = merge(base, ours, theirs);
  assert.deepStrictEqual(clashes, []);
  assert.deepStrictEqual(Object.entries(merged), [
    ["first", "F"],
    ["a", "A2"],
    ["mine", "M"],
    ["b", "B"],
    ["new", "N"],
    ["next", "N2"],
    ["c", ["C", ["x"]]],
  ]);
});

test("catalogs: a key both sides changed is named, and no side's text is dropped unseen", () => {
  const clash = (base, ours, theirs) => {
    const { merged, clashes } = merge(base, ours, theirs);
    return [clashes, merged.k];
  };
  assert.deepStrictEqual(clash({ k: "1" }, { k: "2" }, { k: "3" }), [["k"], "2"]);
  assert.deepStrictEqual(clash({}, { k: "2" }, { k: "3" }), [["k"], "2"]);
  assert.deepStrictEqual(clash({ k: "1" }, { k: "2" }, {}), [["k"], "2"]);
  assert.deepStrictEqual(clash({ k: "1" }, {}, { k: "3" }), [["k"], "3"]);
  assert.deepStrictEqual(clash({ k: "1" }, { k: "2" }, { k: "2" }), [[], "2"]);
  assert.deepStrictEqual(clash({ k: "1" }, { k: "1" }, {}), [[], undefined]);
});
