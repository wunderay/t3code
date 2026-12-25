import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { hasStorageCleanupRules, storageCleanupEntryName } from "./storage-cleanup";

const rules = {
  worktreeKeepWhen: "uncommitted-changes",
  worktreeAfterDays: null,
  worktreeSettledAfterDays: null,
  worktreeDiscardAfterDays: null,
  worktreeOnMerge: false,
  worktreeOnDelete: false,
  worktreeUnchanged: false,
} as const;

const allOff = {
  ...DEFAULT_SERVER_SETTINGS,
  storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, ...rules },
};

describe("hasStorageCleanupRules", () => {
  it("finds a rule on the machine or in one project's own worktree rules", () => {
    expect(hasStorageCleanupRules(DEFAULT_SERVER_SETTINGS)).toBe(true);
    expect(hasStorageCleanupRules(allOff)).toBe(false);
    expect(
      hasStorageCleanupRules({
        ...allOff,
        storageCleanup: { ...allOff.storageCleanup, logsAfterDays: 30 },
      }),
    ).toBe(true);
    expect(
      hasStorageCleanupRules({
        ...allOff,
        storageCleanup: { ...allOff.storageCleanup, worktreeDiscardAfterDays: 2 },
      }),
    ).toBe(true);
    const project = (worktreeOnMerge: boolean) => ({
      ...allOff,
      projectSettingsOverrides: {
        "/repo": {
          worktreeCleanup: { mode: "custom" as const, rules: { ...rules, worktreeOnMerge } },
        },
      },
    });
    expect(hasStorageCleanupRules(project(true))).toBe(true);
    expect(hasStorageCleanupRules(project(false))).toBe(false);
  });
});

describe("storageCleanupEntryName", () => {
  it("names a thread's worktree by its folder and a loose one by its path", () => {
    const entry = {
      kind: "worktree",
      outcome: "removed",
      reason: "merged",
      path: "/home/me/.t3/worktrees/repo/feature-x",
      projectPath: "/repo",
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Feature X",
      bytes: 10,
      files: null,
    } as const;
    expect(storageCleanupEntryName(entry)).toBe("feature-x");
    expect(storageCleanupEntryName({ ...entry, threadId: null })).toBe(entry.path);
    expect(storageCleanupEntryName({ ...entry, kind: "logs" })).toBe("Rotated logs");
  });
});
