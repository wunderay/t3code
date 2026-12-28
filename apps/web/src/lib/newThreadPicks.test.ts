import { describe, expect, it } from "vite-plus/test";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { setLocalStorageItem } from "../hooks/useLocalStorage";
import {
  isRecentNewThread,
  newThreadIsolationPatch,
  readNewThreadPicks,
  rememberNewThreads,
  rememberNewThreadIsolation,
  rememberNewThreadPick,
  startAfterNewThreadIsolation,
  withLastWorkspacePick,
} from "./newThreadPicks";

const resolved = (source: "environment" | "project" | "t3.json") =>
  ({
    settings: { defaultThreadEnvMode: "local" },
    sources: { defaultThreadEnvMode: source },
    overrides: {},
  }) as never;

describe("withLastWorkspacePick", () => {
  it("replaces the environment-wide workspace default with the last pick", () => {
    expect(withLastWorkspacePick(resolved("environment"), { envMode: "worktree" })).toMatchObject({
      settings: { defaultThreadEnvMode: "worktree" },
    });
  });

  it.each(["project", "t3.json"] as const)("keeps a default set in %s", (source) => {
    expect(withLastWorkspacePick(resolved(source), { envMode: "worktree" })).toMatchObject({
      settings: { defaultThreadEnvMode: "local" },
    });
  });
});

describe("rememberNewThreadPick", () => {
  it("keeps each pick when the other is picked later", () => {
    rememberNewThreadPick({ runtimeMode: "approval-required" });
    rememberNewThreadPick({ envMode: "worktree" });
    expect(readNewThreadPicks()).toEqual({ runtimeMode: "approval-required", envMode: "worktree" });
  });
});

describe("newThreadIsolationPatch", () => {
  const thread = "thread-new" as ThreadId;

  it("gives a new thread the isolation choices last set on the same environment", () => {
    rememberNewThreadIsolation("laptop", { backend: "srt", network: "provider" });
    rememberNewThreadIsolation("server", { network: "any" });
    expect(newThreadIsolationPatch("laptop", thread, undefined)).toEqual({
      threadIsolationOverrides: { [thread]: { backend: "srt", network: "provider" } },
    });
  });

  it("writes nothing once the choices were reset", () => {
    rememberNewThreadIsolation("laptop", { network: "provider" });
    rememberNewThreadIsolation("laptop", {});
    expect(newThreadIsolationPatch("laptop", thread, undefined)).toBeNull();
    expect(newThreadIsolationPatch("never-set", thread, undefined)).toBeNull();
  });

  it("never applies another thread's opt-out, even from an older client", () => {
    setLocalStorageItem(
      "t3code:new-thread-isolation:v1",
      { legacy: { disabled: true, network: "provider" }, disabledOnly: { disabled: true } },
      Schema.Unknown,
    );
    expect(newThreadIsolationPatch("disabledOnly", thread, undefined)).toBeNull();
    expect(newThreadIsolationPatch("legacy", thread, undefined)).toEqual({
      threadIsolationOverrides: { [thread]: { network: "provider" } },
    });
    rememberNewThreadIsolation("laptop", { network: "listed" });
    rememberNewThreadIsolation("laptop", { disabled: true });
    expect(newThreadIsolationPatch("laptop", thread, undefined)).toEqual({
      threadIsolationOverrides: { [thread]: { network: "listed" } },
    });
  });

  it("keeps what was chosen on the thread before its first send", () => {
    // "No sandbox" in the composer of a new thread: the send must not erase it.
    expect(newThreadIsolationPatch("never-set", thread, { disabled: true })).toBeNull();
    rememberNewThreadIsolation("laptop", { backend: "srt", network: "provider" });
    expect(newThreadIsolationPatch("laptop", thread, { disabled: true, network: "any" })).toEqual({
      threadIsolationOverrides: {
        [thread]: { backend: "srt", network: "any", disabled: true },
      },
    });
  });
});

describe("isRecentNewThread", () => {
  it("names the recent new threads of each environment, whatever order sends finish in", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `thread-${i}` as ThreadId);
    rememberNewThreads("laptop", [ids[1]!, ids[2]!]);
    rememberNewThreads("laptop", [ids[0]!]);
    rememberNewThreads("server", [ids[3]!]);
    expect([0, 1, 2].map((i) => isRecentNewThread("laptop", ids[i]!))).toEqual([true, true, true]);
    expect(isRecentNewThread("laptop", ids[3]!)).toBe(false);
    for (const id of ids.slice(4)) rememberNewThreads("laptop", [id]);
    expect(isRecentNewThread("laptop", ids[2]!)).toBe(false);
    expect(isRecentNewThread("laptop", ids[0]!)).toBe(true);
  });
});

describe("startAfterNewThreadIsolation", () => {
  it("starts the first turn only once the isolation choices are saved", async () => {
    let finishSave: (failure: string | null) => void = () => undefined;
    const started: string[] = [];
    const result = startAfterNewThreadIsolation(
      () => new Promise<string | null>((resolve) => (finishSave = resolve)),
      async () => {
        started.push("turn");
        return "started";
      },
    );
    await Promise.resolve();
    expect(started).toEqual([]);
    finishSave(null);
    expect(await result).toBe("started");
    expect(started).toEqual(["turn"]);
  });

  it("returns a failed save without starting the turn", async () => {
    let started = false;
    const result = await startAfterNewThreadIsolation(
      async () => "save failed",
      async () => {
        started = true;
        return "started";
      },
    );
    expect(result).toBe("save failed");
    expect(started).toBe(false);
  });
});
