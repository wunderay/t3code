import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectCloneSnapshot } from "@t3tools/contracts/projectClone";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { addProjectToMachine, withDecodedBom } from "./addProjectToMachine";

const { clonesAtom, startReply, startHandled, target, swapHolds } = vi.hoisted(() => ({
  swapHolds: [] as Array<() => boolean>,
  clonesAtom: { current: null as Atom.Writable<ReadonlyArray<ProjectCloneSnapshot>> | null },
  startReply: { projectId: "" },
  startHandled: { resolve: () => {} },
  target: { projectRoot: "/work/repo", files: new Map<string, string>() },
}));

vi.mock("@t3tools/client-runtime/state/runtime", async () => {
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const Cause = await import("effect/Cause");
  return {
    executeAtomQuery: vi.fn(async () =>
      AsyncResult.success({ contents: "KEY=value\n", byteLength: 10, truncated: false }),
    ),
    squashAtomCommandFailure: (result: AsyncResult.Failure<unknown, unknown>) =>
      Cause.squash(result.cause),
    runAtomCommand: vi.fn(async (_registry: unknown, command: unknown, { input }) => {
      if (command !== "writeFile")
        return AsyncResult.success({ projectId: startReply.projectId, cwd: "/work/repo" });
      // The server only writes below a registered project's folder.
      if (input.cwd !== target.projectRoot && !input.cwd.startsWith(`${target.projectRoot}/`))
        return AsyncResult.failure(
          Cause.fail(new Error(`'${input.cwd}' is not a registered project`)),
        );
      target.files.set(`${input.cwd}/${input.relativePath}`, input.contents);
      return AsyncResult.success({ relativePath: input.relativePath });
    }),
  };
});
vi.mock(import("./clientSwap"), async (original) => ({
  ...(await original()),
  holdClientSwapWhile: (isBusy) => void swapHolds.push(isBusy),
}));
vi.mock("../state/projectClones", async () => {
  const Atom = await import("effect/reactivity/Atom");
  clonesAtom.current = Atom.make<ReadonlyArray<ProjectCloneSnapshot>>([]);
  return { environmentProjectClonesAtom: () => clonesAtom.current };
});
vi.mock("../state/sourceControl", () => ({ sourceControlEnvironment: {} }));
vi.mock("../state/projects", () => ({
  projectEnvironment: { readFile: vi.fn(), writeFile: "writeFile" },
}));
vi.mock("../components/sourceControlAppAccessToast", () => ({
  suggestAppAccessForRemote: vi.fn(() => startHandled.resolve()),
}));

describe("withDecodedBom", () => {
  it.each([
    ["restores a BOM the read decoded away", "FOO=bar\n", 11, "\uFEFFFOO=bar\n"],
    ["leaves text without a BOM alone", "FOO=bar\n", 8, "FOO=bar\n"],
    ["counts multi-byte characters as bytes", "KEY=é€\n", 10, "KEY=é€\n"],
  ])("%s", (_name, contents, byteLength, expected) => {
    expect(withDecodedBom({ contents, byteLength })).toBe(expected);
  });
});

describe("addProjectToMachine", () => {
  beforeEach(() => {
    target.projectRoot = "/work/repo";
    target.files.clear();
  });

  it("waits for the new clone when the start reply beats the list for a reused project", async () => {
    const reusedId = ProjectId.make("project-reused");
    startReply.projectId = reusedId;
    const snapshot = (
      phase: ProjectCloneSnapshot["phase"],
      startedAt: string,
      sequence: number,
    ): ProjectCloneSnapshot => ({
      projectId: reusedId,
      remoteUrl: "https://github.com/acme/repo.git",
      destinationPath: "/work/repo",
      repository: null,
      phase,
      stage: "connecting",
      percent: null,
      detail: null,
      error: phase === "failed" ? "Authentication failed" : null,
      startedAt,
      endedAt: null,
      sequence,
    });
    const atom = clonesAtom.current!;
    appAtomRegistry.set(atom, [snapshot("failed", "2026-12-09T10:00:00.000Z", 7)]);
    const handled = new Promise<void>((resolve) => {
      startHandled.resolve = resolve;
    });

    const added = addProjectToMachine(
      {
        source: { environmentId: EnvironmentId.make("source"), cwd: "/src/repo" },
        subdirectory: "",
        target: { environmentId: EnvironmentId.make("target"), label: "Target" },
        projectId: ProjectId.make("project-requested"),
        title: "repo",
        remoteUrl: "https://github.com/acme/repo.git",
        destinationPath: "/work/repo",
        files: [".env"],
        base64: false,
      },
      { waitUntilReady: true },
    );
    await handled;
    // The files copy through this page.
    expect(swapHolds.some((isBusy) => isBusy())).toBe(true);
    appAtomRegistry.set(atom, [snapshot("running", "2026-12-09T10:05:00.000Z", 8)]);
    appAtomRegistry.set(atom, [snapshot("done", "2026-12-09T10:05:00.000Z", 9)]);

    await expect(added).resolves.toBe(reusedId);
    expect([...target.files]).toEqual([["/work/repo/.env", "KEY=value\n"]]);
    expect(swapHolds.some((isBusy) => isBusy())).toBe(false);
  });

  it("copies ignored files into a nested project's own folder", async () => {
    const projectId = ProjectId.make("project-nested");
    startReply.projectId = projectId;
    target.projectRoot = "/work/repo/apps/web";
    const handled = new Promise<void>((resolve) => {
      startHandled.resolve = resolve;
    });

    const added = addProjectToMachine(
      {
        source: { environmentId: EnvironmentId.make("source"), cwd: "/src/repo/apps/web" },
        subdirectory: "apps/web",
        target: { environmentId: EnvironmentId.make("target"), label: "Target" },
        projectId,
        title: "web",
        remoteUrl: "https://github.com/acme/repo.git",
        destinationPath: "/work/repo",
        files: [".env"],
        base64: false,
      },
      { waitUntilReady: true },
    );
    await handled;
    appAtomRegistry.set(clonesAtom.current!, [
      {
        projectId,
        remoteUrl: "https://github.com/acme/repo.git",
        destinationPath: "/work/repo",
        repository: null,
        phase: "done",
        stage: "connecting",
        percent: null,
        detail: null,
        error: null,
        startedAt: "2026-12-09T10:00:00.000Z",
        endedAt: null,
        sequence: 1,
      },
    ]);

    await expect(added).resolves.toBe(projectId);
    expect([...target.files]).toEqual([["/work/repo/apps/web/.env", "KEY=value\n"]]);
  });
});
