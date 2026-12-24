import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { subagentGroupTiming } from "./SubagentGroupCard.logic";

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("subagentGroupTiming", () => {
  it("spans the first start to the last finish once every agent settled", () => {
    expect(
      subagentGroupTiming([
        {
          status: "completed",
          startedAt: at("2026-12-18T10:01:00.000Z"),
          completedAt: at("2026-12-18T10:03:00.000Z"),
        },
        {
          status: "failed",
          startedAt: at("2026-12-18T10:00:00.000Z"),
          completedAt: at("2026-12-18T10:02:00.000Z"),
        },
      ]),
    ).toEqual({
      status: "completed",
      startedAt: "2026-12-18T10:00:00.000Z",
      completedAt: "2026-12-18T10:03:00.000Z",
    });
  });

  it("keeps running with no end while any agent is live", () => {
    expect(
      subagentGroupTiming([
        {
          status: "completed",
          startedAt: at("2026-12-18T10:00:00.000Z"),
          completedAt: at("2026-12-18T10:03:00.000Z"),
        },
        { status: "waiting", startedAt: at("2026-12-18T10:01:00.000Z"), completedAt: null },
      ]),
    ).toEqual({ status: "running", startedAt: "2026-12-18T10:00:00.000Z", completedAt: null });
  });

  it("has no end when a settled agent never recorded one", () => {
    expect(
      subagentGroupTiming([
        {
          status: "completed",
          startedAt: at("2026-12-18T10:00:00.000Z"),
          completedAt: at("2026-12-18T10:03:00.000Z"),
        },
        { status: "interrupted", startedAt: at("2026-12-18T10:00:00.000Z"), completedAt: null },
      ]),
    ).toEqual({ status: "completed", startedAt: "2026-12-18T10:00:00.000Z", completedAt: null });
  });
});
