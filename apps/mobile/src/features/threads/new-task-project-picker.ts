import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export function createNewTaskProjectPicker() {
  let pending: { controller: AbortController; scratch: boolean } | null = null;
  const cancel = () => {
    pending?.controller.abort();
    pending = null;
  };
  const run = async (scratch: boolean, select: (signal: AbortSignal) => Promise<void>) => {
    if (scratch && pending?.scratch) return;
    cancel();
    const request = { controller: new AbortController(), scratch };
    pending = request;
    try {
      await select(request.controller.signal);
    } finally {
      if (pending === request) pending = null;
    }
  };
  return {
    cancel,
    addProject(environmentId: EnvironmentId | null) {
      cancel();
      return {
        name: "AddProject" as const,
        params: environmentId ? { environmentId } : undefined,
      };
    },
    choose(
      project: EnvironmentProject,
      select: (project: EnvironmentProject, signal: AbortSignal) => Promise<void>,
    ) {
      return run(false, (signal) => select(project, signal));
    },
    startScratch(
      open: (signal: AbortSignal) => Promise<EnvironmentProject | null>,
      select: (project: EnvironmentProject, signal: AbortSignal) => Promise<void>,
    ) {
      return run(true, async (signal) => {
        const project = await open(signal);
        if (project && !signal.aborted) await select(project, signal);
      });
    },
  };
}

export async function resolveNewTaskProjectSelection(
  project: EnvironmentProject,
  options: {
    readonly draftId: string | undefined;
    readonly incomingShareId: string | undefined;
    readonly returnToDraft: boolean;
    readonly retargetDraft: (draftId: string, signal: AbortSignal | undefined) => Promise<boolean>;
  },
  signal?: AbortSignal,
) {
  if (signal?.aborted) return null;
  if (options.draftId === undefined && options.returnToDraft) {
    return { kind: "existing" as const, project };
  }
  // Restamp only on choice, so backing out leaves the draft as it was.
  const retargeted =
    options.draftId === undefined
      ? false
      : await options.retargetDraft(options.draftId, signal).then(
          (found) => found,
          () => null,
        );
  if (signal?.aborted) return null;
  if (retargeted === null) return { kind: "retarget-failed" as const };
  const draftId = retargeted ? options.draftId : undefined;
  return {
    kind: "draft" as const,
    route: {
      name: "Thread" as const,
      params: {
        draft: {
          environmentId: String(project.environmentId),
          projectId: String(project.id),
          ...(!draftId && !options.incomingShareId ? { allowLoadBalancing: true as const } : {}),
          draftId,
          incomingShareId: options.incomingShareId,
        },
      },
    },
  };
}
