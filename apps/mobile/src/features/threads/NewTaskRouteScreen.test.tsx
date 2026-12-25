import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import {
  createNewTaskProjectPicker,
  resolveNewTaskProjectSelection,
} from "./new-task-project-picker";

const environmentId = EnvironmentId.make("env-1");

function project(id: string): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: "worktree",
    scripts: [],
    createdAt: "2026-10-26T00:00:00Z",
    updatedAt: "2026-10-26T00:00:00Z",
  };
}

const regular = project("app");
const scratch = project("scratch");
type Selection = Awaited<ReturnType<typeof resolveNewTaskProjectSelection>>;

function savedDraftSelection(
  outcomes: Selection[],
  retarget: (project: EnvironmentProject, signal?: AbortSignal) => Promise<boolean>,
) {
  return async (project: EnvironmentProject, signal?: AbortSignal) => {
    const outcome = await resolveNewTaskProjectSelection(
      project,
      {
        draftId: "existing-draft",
        incomingShareId: undefined,
        returnToDraft: false,
        retargetDraft: (_draftId, signal) => retarget(project, signal),
      },
      signal,
    );
    if (outcome !== null) outcomes.push(outcome);
  };
}

const appDraftSelection = {
  kind: "draft",
  route: {
    name: "Thread",
    params: { draft: { environmentId, projectId: regular.id, draftId: "existing-draft" } },
  },
};

it("keeps the project picked while No project was still opening", async () => {
  const picker = createNewTaskProjectPicker();
  const opening = Promise.withResolvers<EnvironmentProject>();
  const outcomes: Selection[] = [];
  const select = async (project: EnvironmentProject, signal?: AbortSignal) => {
    const outcome = await resolveNewTaskProjectSelection(
      project,
      {
        draftId: undefined,
        incomingShareId: undefined,
        returnToDraft: true,
        retargetDraft: async () => false,
      },
      signal,
    );
    if (outcome !== null) outcomes.push(outcome);
  };
  const pending = picker.startScratch(() => opening.promise, select);
  await picker.choose(regular, select);
  opening.resolve(scratch);
  await pending;

  expect(outcomes).toEqual([{ kind: "existing", project: regular }]);
});

it("opens Add project on the draft machine and cancels an unfinished No project pick", async () => {
  const picker = createNewTaskProjectPicker();
  const opening = Promise.withResolvers<EnvironmentProject>();
  const outcomes: Selection[] = [];
  const retargeted: EnvironmentProject[] = [];
  const select = savedDraftSelection(outcomes, async (project) => {
    retargeted.push(project);
    return true;
  });
  const pending = picker.startScratch(() => opening.promise, select);
  expect(picker.addProject(environmentId)).toEqual({
    name: "AddProject",
    params: { environmentId },
  });
  opening.resolve(scratch);
  await pending;

  expect(retargeted).toEqual([]);
  expect(outcomes).toEqual([]);
});

it("keeps the picked project after backing out and reopening while No project is pending", async () => {
  const firstPicker = createNewTaskProjectPicker();
  const opening = Promise.withResolvers<EnvironmentProject>();
  const retargeting = Promise.withResolvers<boolean>();
  const outcomes: Selection[] = [];
  const select = savedDraftSelection(outcomes, (project) =>
    project.id === scratch.id ? retargeting.promise : Promise.resolve(true),
  );
  const pending = firstPicker.startScratch(() => opening.promise, select);
  firstPicker.cancel();
  const reopenedPicker = createNewTaskProjectPicker();
  await reopenedPicker.choose(regular, select);
  opening.resolve(scratch);
  retargeting.resolve(true);
  await pending;

  expect(outcomes).toEqual([appDraftSelection]);
});

it.each(["manual", "scratch"] as const)(
  "cancels a pending %s draft retarget when another project is picked",
  async (kind) => {
    const previous = kind === "manual" ? project("other") : scratch;
    const picker = createNewTaskProjectPicker();
    const retargeting = Promise.withResolvers<boolean>();
    const startedRetargeting = Promise.withResolvers<AbortSignal>();
    const outcomes: Selection[] = [];
    const select = savedDraftSelection(outcomes, (project, signal) => {
      if (project.id !== previous.id) return Promise.resolve(true);
      if (!signal) throw new Error("Selection requires cancellation");
      startedRetargeting.resolve(signal);
      return retargeting.promise;
    });
    const pending =
      kind === "manual"
        ? picker.choose(previous, select)
        : picker.startScratch(async () => scratch, select);
    const signal = await startedRetargeting.promise;
    expect(signal.aborted).toBe(false);
    await picker.choose(regular, select);
    expect(signal.aborted).toBe(true);
    retargeting.resolve(true);
    await pending;

    expect(outcomes).toEqual([appDraftSelection]);
  },
);
