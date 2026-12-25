import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { worktreeDeletion, worktreeRemovalRefusal } from "./worktreeDeletion.ts";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const thread = {
  environmentId,
  id: ThreadId.make("thread"),
  projectId,
  branch: "feature" as string | null,
  worktreePath: "/worktrees/feature" as string | null,
};
const configs = (worktreeOnDelete: boolean, deletedWorktreeDiscard?: boolean) =>
  new Map([
    [
      environmentId,
      {
        environment: { capabilities: { deletedWorktreeDiscard } },
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeOnDelete },
        },
      } as ServerConfig,
    ],
  ]);
const told = (
  threads: ReadonlyArray<Partial<typeof thread>>,
  ...[on, whole]: [boolean, boolean]
) => {
  const targets = threads.map((overrides) => ({ ...thread, ...overrides }));
  const { notice, discards } = worktreeDeletion(targets, configs(on, whole));
  return { notice, discards: targets.map(discards) };
};

it("lets a deletion discard the worktree only with the text that says so", () => {
  const other = { id: ThreadId.make("other"), worktreePath: null };
  expect(told([{}], true, true)).toEqual({
    notice: expect.stringContaining("its worktree with everything in it"),
    discards: [true],
  });
  expect(told([other, {}], true, true)).toEqual({
    notice: expect.stringContaining("their worktrees with everything in them"),
    discards: [false, true],
  });
  expect(told([{}], true, false)).toEqual({
    notice: expect.stringContaining("unless it has local changes"),
    discards: [false],
  });
  expect(told([other, {}], true, false)).toEqual({
    notice: expect.stringContaining("except those with local changes"),
    discards: [false, false],
  });
});

it("says nothing about worktrees that the server leaves alone", () => {
  const nothing = { notice: null, discards: [false] };
  expect(told([{}], false, true)).toEqual(nothing);
  expect(told([{ worktreePath: null }], true, true)).toEqual(nothing);
  expect(told([{ branch: null }], true, true)).toEqual(nothing);
  expect(worktreeDeletion([thread], new Map()).notice).toBeNull();
});

it("keeps to the older text when one of the servers does not know the new rule", () => {
  const old = { ...thread, environmentId: EnvironmentId.make("old") };
  const servers = new Map([
    ...configs(true, true),
    [old.environmentId, configs(true).get(environmentId)!] as const,
  ]);
  const { notice, discards } = worktreeDeletion([thread, old], servers);
  expect(notice).toContain("except those with local changes");
  expect([thread, old].map(discards)).toEqual([false, false]);
});

it("tells a refused removal from any other failure", () => {
  const detail = "'/worktrees/feature' contains modified or untracked files: a.txt";
  expect(worktreeRemovalRefusal({ _tag: "GitCommandError", detail })).toBe(detail);
  expect(worktreeRemovalRefusal(new Error("Connection lost"))).toBeNull();
  expect(worktreeRemovalRefusal({ _tag: "EnvironmentAuthorizationError", detail })).toBeNull();
});
