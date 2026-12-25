import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { sortThreadFamily, threadFamilyRows } from "./threadFamilySort.ts";

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-01T00:${String(minute).padStart(2, "0")}:00.000Z`);

const thread = (
  id: string,
  minute: number,
  parent: string | null,
  relationship: "fork" | "subagent" | null = parent === null ? null : "fork",
  sideChat?: boolean,
) => ({
  id: ThreadId.make(id),
  title: id,
  createdAt: at(minute),
  updatedAt: at(minute),
  latestUserMessageAt: null,
  lineage: {
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    relationshipToParent: relationship,
    rootThreadId: ThreadId.make("root"),
    ...(sideChat === undefined ? {} : { sideChat }),
  },
});

const summary = (rows: ReturnType<typeof threadFamilyRows>) =>
  rows.map((row) => `${"  ".repeat(row.depth)}${row.thread.id}:${row.relationship}`);

const family = [
  thread("fork-b", 5, "root"),
  thread("agent", 3, "fork-a", "subagent"),
  thread("root", 0, null),
  thread("fork-a", 1, "root"),
  thread("side", 4, "root", "fork", true),
];
const ids = (rows: ReturnType<typeof threadFamilyRows>) => rows.map((row) => row.thread.id);

describe("threadFamilyRows", () => {
  it("nests each thread under its parent, newest sibling first", () => {
    expect(summary(threadFamilyRows(family, "tree"))).toEqual([
      "root:root",
      "  fork-b:fork",
      "  side:sideChat",
      "  fork-a:fork",
      "    agent:subagent",
    ]);
  });

  it("lists the family flat by creation, saying whose thread each is", () => {
    const newest = threadFamilyRows(family, "newest");
    expect(newest.map((row) => `${row.thread.id}<${row.parent?.id ?? ""}`)).toEqual([
      "fork-b<root",
      "side<root",
      "agent<fork-a",
      "fork-a<root",
      "root<",
    ]);
    expect(newest.every((row) => row.depth === 0)).toBe(true);
    expect(ids(threadFamilyRows(family, "oldest"))).toEqual(ids(newest).toReversed());
  });

  it("orders by last activity, not by creation or bookkeeping updates", () => {
    const rows = threadFamilyRows(
      [
        { ...thread("renamed", 2, null), latestRunCompletedAt: at(3), updatedAt: at(50) },
        { ...thread("answered", 1, null), latestUserMessageAt: at(9), latestRunCompletedAt: null },
        { ...thread("finished", 0, null), latestUserMessageAt: at(4), latestRunCompletedAt: at(8) },
        thread("never-ran", 7, null),
        { ...thread("queued", 0, null), latestRunRequestedAt: at(11) },
        { ...thread("started", 0, null), latestRunStartedAt: at(10) },
      ],
      "active",
    );
    expect(ids(rows)).toEqual([
      "queued",
      "started",
      "answered",
      "finished",
      "never-ran",
      "renamed",
    ]);
    expect(rows[0]!.time).toBe("2026-12-01T00:11:00.000Z");
  });

  it("orders names as a person reads them", () => {
    const names = [thread("step 10", 1, null), thread("Step 2", 2, null), thread("audit", 3, null)];
    expect(ids(threadFamilyRows(names, "name"))).toEqual(["audit", "Step 2", "step 10"]);
  });

  it("keeps equal times in one order however the server sends them", () => {
    const batch = [thread("b", 1, "root"), thread("c", 1, "root"), thread("a", 1, "root")];
    for (const sort of ["newest", "oldest", "active", "tree"] as const) {
      expect(ids(threadFamilyRows(batch, sort))).toEqual(["a", "b", "c"]);
    }
  });

  it("keeps a thread whose parent left the family, and threads in a parent cycle", () => {
    const broken = [
      thread("orphan", 1, "archived"),
      thread("a", 2, "b"),
      thread("b", 3, "a"),
      thread("root", 0, null),
    ];
    expect(summary(threadFamilyRows(broken, "tree"))).toEqual([
      "root:root",
      "orphan:fork",
      "b:fork",
      "  a:fork",
    ]);
    expect(ids(threadFamilyRows(broken, "newest"))).toEqual(["b", "a", "orphan", "root"]);
    expect(threadFamilyRows([thread("own", 1, "own")], "newest")[0]!.parent).toBeNull();
  });
});

it("keeps pinned rows on top and rows of unknown age last in every order", () => {
  const row = (id: string, minute: number | null, pinRank?: number) => {
    const time = minute === null ? null : at(minute);
    return { id, title: id, createdAt: time, activeAt: time, pinRank };
  };
  const rows = [row("unloaded", null), row("old", 1), row("new", 2), row("parent", 0, 0)];
  const order = (sort: "newest" | "oldest" | "active") =>
    sortThreadFamily(rows, sort, (key) => key).map(({ id }) => id);
  expect(order("newest")).toEqual(["parent", "new", "old", "unloaded"]);
  expect(order("oldest")).toEqual(["parent", "old", "new", "unloaded"]);
  expect(order("active")).toEqual(["parent", "new", "old", "unloaded"]);
});
