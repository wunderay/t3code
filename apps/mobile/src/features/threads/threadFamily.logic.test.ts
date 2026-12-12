import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { threadFamilyRows } from "./threadFamily.logic";

const thread = (
  id: string,
  minute: number,
  parent: string | null,
  relationship: "fork" | "subagent" | null = parent === null ? null : "fork",
  sideChat?: boolean,
) => ({
  id: ThreadId.make(id),
  createdAt: DateTime.makeUnsafe(`2026-12-01T00:${String(minute).padStart(2, "0")}:00.000Z`),
  lineage: {
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    relationshipToParent: relationship,
    rootThreadId: ThreadId.make("root"),
    ...(sideChat === undefined ? {} : { sideChat }),
  },
});

const summary = (rows: ReturnType<typeof threadFamilyRows>) =>
  rows.map((row) => `${"  ".repeat(row.depth)}${row.thread.id}:${row.relationship}`);

describe("threadFamilyRows", () => {
  it("nests each thread under its parent, oldest sibling first", () => {
    expect(
      summary(
        threadFamilyRows([
          thread("fork-b", 5, "root"),
          thread("agent", 3, "fork-a", "subagent"),
          thread("root", 0, null),
          thread("fork-a", 1, "root"),
          thread("side", 4, "root", "fork", true),
        ]),
      ),
    ).toEqual([
      "root:root",
      "  fork-a:fork",
      "    agent:subagent",
      "  side:sideChat",
      "  fork-b:fork",
    ]);
  });

  it("keeps a thread whose parent left the family, and threads in a parent cycle", () => {
    expect(
      summary(
        threadFamilyRows([
          thread("orphan", 1, "archived"),
          thread("a", 2, "b"),
          thread("b", 3, "a"),
        ]),
      ),
    ).toEqual(["orphan:fork", "a:fork", "  b:fork"]);
  });
});
