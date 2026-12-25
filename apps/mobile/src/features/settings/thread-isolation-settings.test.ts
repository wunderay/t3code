import type { ThreadIsolationStatus } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  isolationMode,
  isolationModePatch,
  isolationEntries,
  isolationNeedsAttention,
  isVariableEntry,
  unavailableBackends,
} from "./thread-isolation-settings";

describe("isolation mode", () => {
  it("is on or off", () => {
    expect(isolationMode(false)).toBe("off");
    expect(isolationMode(true)).toBe("on");
  });

  it("writes only a change", () => {
    expect(isolationModePatch("off", true)).toEqual({ threadIsolation: false });
    expect(isolationModePatch("off", false)).toBeNull();
    expect(isolationModePatch("on", true)).toBeNull();
    expect(isolationModePatch("on", false)).toEqual({ threadIsolation: true });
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

it("keeps a folder and a NAME=value whole, and splits names", () => {
  expect(isolationEntries("/a b\r\n/c\n/c", "readableFolders")).toEqual(["/a b", "/c"]);
  const typed = "JAVA_HOME EXTRA\nSDK=C:\\Users\\Some One\\Sdk";
  const entries = isolationEntries(typed, "environment");
  expect(entries).toEqual(["JAVA_HOME", "EXTRA", "SDK=C:\\Users\\Some One\\Sdk"]);
  expect(entries.every(isVariableEntry)).toBe(true);
  expect(isVariableEntry("A-B=1")).toBe(false);
});
