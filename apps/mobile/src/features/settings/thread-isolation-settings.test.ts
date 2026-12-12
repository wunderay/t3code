import type { ThreadIsolationStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isolationMode,
  isolationModePatch,
  isolationNeedsAttention,
  unavailableBackends,
} from "./thread-isolation-settings";

describe("isolation mode", () => {
  it("reads Off, Prefer and Require from the two settings", () => {
    expect(isolationMode(false, true)).toBe("off");
    expect(isolationMode(true, false)).toBe("prefer");
    expect(isolationMode(true, true)).toBe("require");
  });

  it("writes only what a mode changes", () => {
    expect(isolationModePatch("off", true, false)).toEqual({ threadIsolation: false });
    expect(isolationModePatch("off", false, false)).toBeNull();
    expect(isolationModePatch("prefer", true, false)).toBeNull();
    expect(isolationModePatch("require", true, false)).toEqual({
      threadIsolationPolicy: { refuseUnisolated: true },
    });
    // Turning it on keeps the stored refusal unless the mode says otherwise, as web does.
    expect(isolationModePatch("require", false, true)).toEqual({ threadIsolation: true });
    expect(isolationModePatch("prefer", false, true)).toEqual({
      threadIsolation: true,
      threadIsolationPolicy: { refuseUnisolated: false },
    });
  });
});

describe("isolation status", () => {
  const status: ThreadIsolationStatus = {
    backend: "srt",
    detail: "",
    srt: { notIsolated: {} },
    docker: { notIsolated: {}, unavailable: "Docker is not running" },
  };

  it("lists the backends that cannot run, by name", () => {
    expect(unavailableBackends(status)).toEqual(["Docker: Docker is not running."]);
    expect(unavailableBackends(undefined)).toEqual([]);
  });

  it("needs attention when no sandbox runs, srt can be set up, or a thread went without", () => {
    expect(isolationNeedsAttention(status)).toBe(false);
    expect(isolationNeedsAttention({ ...status, backend: null, detail: "x" })).toBe(true);
    expect(isolationNeedsAttention({ ...status, canSetUp: true })).toBe(true);
    expect(
      isolationNeedsAttention({ ...status, threads: { t1: "OpenCode is not supported" } }),
    ).toBe(true);
    expect(
      isolationNeedsAttention({ ...status, srt: { notIsolated: { opencode: "not supported" } } }),
    ).toBe(true);
  });
});
