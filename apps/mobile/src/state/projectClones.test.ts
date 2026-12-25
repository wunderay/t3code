import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectCloneSnapshot } from "@t3tools/contracts/projectClone";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

vi.mock("./atom-registry", async () => {
  const AtomRegistry = await import("effect/reactivity/AtomRegistry");
  return { appAtomRegistry: AtomRegistry.make() };
});

vi.mock("./sourceControl", async () => {
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const Atom = await import("effect/reactivity/Atom");
  const clones = Atom.family((_id: EnvironmentId) =>
    Atom.make(AsyncResult.success<ReadonlyArray<ProjectCloneSnapshot>>([])),
  );
  return {
    sourceControlEnvironment: {
      projectClones: ({ environmentId }: { environmentId: EnvironmentId }) => clones(environmentId),
    },
  };
});

vi.mock("./server", () => ({ serverEnvironment: {} }));

import { appAtomRegistry } from "./atom-registry";
import { waitForHandoffClone } from "./projectClones";
import { sourceControlEnvironment } from "./sourceControl";

it("stops waiting when a tracked clone disappears", async () => {
  const environmentId = EnvironmentId.make("box");
  const projectId = ProjectId.make("project");
  const atom = sourceControlEnvironment.projectClones({ environmentId, input: {} });
  const registry: AtomRegistry.AtomRegistry = appAtomRegistry;
  const snapshot = runningClone(projectId);
  const result = waitForHandoffClone(environmentId, projectId);
  expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
  registry.set(
    atom as Atom.Writable<AsyncResult.AsyncResult<ReadonlyArray<ProjectCloneSnapshot>>>,
    AsyncResult.success([snapshot]),
  );
  registry.set(
    atom as Atom.Writable<AsyncResult.AsyncResult<ReadonlyArray<ProjectCloneSnapshot>>>,
    AsyncResult.success([]),
  );
  expect(await Promise.race([result, Promise.resolve("pending")])).toBeNull();
});

it("ends the wait when the first fresh snapshot has already lost the clone", async () => {
  const environmentId = EnvironmentId.make("box");
  const projectId = ProjectId.make("missing");
  const atom = sourceControlEnvironment.projectClones({ environmentId, input: {} });
  const result = waitForHandoffClone(environmentId, projectId);
  appAtomRegistry.set(
    atom as Atom.Writable<AsyncResult.AsyncResult<ReadonlyArray<ProjectCloneSnapshot>>>,
    AsyncResult.success([]),
  );
  expect(await Promise.race([result, Promise.resolve("pending")])).toBeNull();
});

function runningClone(projectId: ProjectId): ProjectCloneSnapshot {
  return {
    projectId,
    remoteUrl: "https://example.com/repo.git",
    destinationPath: "/checkout",
    repository: null,
    phase: "running",
    stage: "connecting",
    percent: null,
    detail: null,
    error: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    sequence: 1,
  };
}

it("completes a fast project copy while the shared progress stream stays open", async () => {
  const environmentId = EnvironmentId.make("fast");
  const projectId = ProjectId.make("copy");
  const done = {
    ...runningClone(projectId),
    phase: "done",
    percent: 100,
    endedAt: "2026-01-01T00:00:01.000Z",
  } as const;
  const stream = Atom.make(Stream.concat(Stream.make([done]), Stream.never));
  const mock = vi.spyOn(sourceControlEnvironment, "projectClones").mockReturnValue(stream);
  const dispose = appAtomRegistry.mount(stream);
  try {
    const result = waitForHandoffClone(environmentId, projectId);
    await expect(result).resolves.toEqual(done);
  } finally {
    dispose();
    mock.mockRestore();
  }
});

it("observes a new terminal update without waiting for the next clone", async () => {
  const environmentId = EnvironmentId.make("west");
  const projectId = ProjectId.make("pending-copy");
  const atom = sourceControlEnvironment.projectClones({
    environmentId,
    input: {},
  }) as Atom.Writable<AsyncResult.AsyncResult<ReadonlyArray<ProjectCloneSnapshot>>>;
  const running = runningClone(projectId);
  const done = {
    ...running,
    phase: "done",
    percent: 100,
    endedAt: "2026-01-01T00:00:01.000Z",
  } as const;
  const result = waitForHandoffClone(environmentId, projectId);
  appAtomRegistry.set(atom, AsyncResult.success([running], { waiting: true }));
  expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
  appAtomRegistry.set(atom, AsyncResult.success([done], { waiting: true }));
  expect(await Promise.race([result, Promise.resolve("pending")])).toEqual(done);
});
