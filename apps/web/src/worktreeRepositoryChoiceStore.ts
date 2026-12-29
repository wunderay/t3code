import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { createTabMergedStorage } from "./lib/storage";
import {
  resolveWorktreeRepositorySelection,
  type WorktreeRepositoryChoice,
} from "@t3tools/client-runtime/state/thread-repositories";

interface WorktreeRepositoryChoiceStore {
  /** Per project, the repositories last chosen for a new worktree thread. */
  readonly chosenByProject: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Per project, the branch its repositories start from where they have it. */
  readonly baseBranchByProject: Readonly<Record<string, string>>;
  /** Per project and repository path, the one folder of it a new worktree thread works in. */
  readonly foldersByProject: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly setFolder: (
    project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
    repositoryPath: string,
    folder: string,
  ) => void;
  readonly setBaseBranch: (
    project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
    baseBranch: string,
  ) => void;
  readonly remember: (
    project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
    repositoryPaths: ReadonlyArray<string>,
  ) => void;
}

const projectKey = (project: { readonly environmentId: EnvironmentId; readonly id: ProjectId }) =>
  `${project.environmentId}\u0000${project.id}`;

const choiceStorage = createTabMergedStorage();

const useWorktreeRepositoryChoiceStore = create<WorktreeRepositoryChoiceStore>()(
  persist(
    (set) => ({
      chosenByProject: {},
      baseBranchByProject: {},
      foldersByProject: {},
      setFolder: (project, repositoryPath, folder) => {
        choiceStorage.claim(projectKey(project), "foldersByProject");
        set((state) => {
          const { [repositoryPath]: _, ...others } =
            state.foldersByProject[projectKey(project)] ?? {};
          return {
            foldersByProject: {
              ...state.foldersByProject,
              [projectKey(project)]:
                folder === "" ? others : { ...others, [repositoryPath]: folder },
            },
          };
        });
      },
      setBaseBranch: (project, baseBranch) => {
        choiceStorage.claim(projectKey(project), "baseBranchByProject");
        set((state) => ({
          baseBranchByProject: { ...state.baseBranchByProject, [projectKey(project)]: baseBranch },
        }));
      },
      remember: (project, repositoryPaths) => {
        choiceStorage.claim(projectKey(project), "chosenByProject");
        set((state) => ({
          chosenByProject: { ...state.chosenByProject, [projectKey(project)]: repositoryPaths },
        }));
      },
    }),
    {
      name: "t3code:worktree-repository-choices:v1",
      storage: choiceStorage,
      partialize: ({ chosenByProject, baseBranchByProject, foldersByProject }) => ({
        chosenByProject,
        baseBranchByProject,
        foldersByProject,
      }),
    },
  ),
);

/** The project's last choice, which a new draft starts from; undefined before the first one. */
export function useRememberedWorktreeRepositories(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null,
): ReadonlyArray<string> | undefined {
  return useWorktreeRepositoryChoiceStore((state) =>
    project === null ? undefined : state.chosenByProject[projectKey(project)],
  );
}

/** Empty until the user names one: each repository then starts from its own default branch. */
export function useWorktreeBaseBranch(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null,
): string {
  return useWorktreeRepositoryChoiceStore((state) =>
    project === null ? "" : (state.baseBranchByProject[projectKey(project)] ?? ""),
  );
}

/** Undefined until the user names a folder: every repository is then checked out whole. */
export function useWorktreeRepositoryFolders(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null,
): Readonly<Record<string, string>> | undefined {
  return useWorktreeRepositoryChoiceStore((state) =>
    project === null ? undefined : state.foldersByProject[projectKey(project)],
  );
}

/**
 * What a new thread's launch sends as its worktree's repositories: the draft's ticks, else the
 * project's remembered ones, each with its remembered folder. Undefined leaves it to the server.
 */
export function useNewWorktreeRepositories(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null,
  choices: ReadonlyArray<WorktreeRepositoryChoice> | null,
  drafted: ReadonlyArray<string> | undefined,
) {
  const remembered = useRememberedWorktreeRepositories(project);
  const folders = useWorktreeRepositoryFolders(project);
  return resolveWorktreeRepositorySelection({
    choices,
    chosen: project === null ? undefined : (drafted ?? remembered),
    folders,
  }).strategyRepositories;
}

export function setWorktreeRepositoryFolder(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
  repositoryPath: string,
  folder: string,
): void {
  useWorktreeRepositoryChoiceStore.getState().setFolder(project, repositoryPath, folder);
}

export function readWorktreeBaseBranch(project: {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
}): string {
  return useWorktreeRepositoryChoiceStore.getState().baseBranchByProject[projectKey(project)] ?? "";
}

export function setWorktreeBaseBranch(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
  baseBranch: string,
): void {
  useWorktreeRepositoryChoiceStore.getState().setBaseBranch(project, baseBranch);
}

export function rememberWorktreeRepositories(
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
  repositoryPaths: ReadonlyArray<string>,
): void {
  useWorktreeRepositoryChoiceStore.getState().remember(project, repositoryPaths);
}
