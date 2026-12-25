import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { DraftId } from "../composerDraftStore";
import { render } from "../../test/render";
import {
  readWorktreeBaseBranch,
  setWorktreeBaseBranch,
  useNewWorktreeRepositories,
} from "../worktreeRepositoryChoiceStore";
import { WorktreeRepositoriesControl } from "./WorktreeRepositoriesControl";

const refresh = vi.fn();
const nineChoices = Array.from({ length: 9 }, (_, index) => ({
  repositoryPath: `/work/repo-${index + 1}`,
  name: `repo-${index + 1}`,
}));
let choices: ReadonlyArray<{ repositoryPath: string; name: string }> | null = nineChoices;

vi.mock("../hooks/useWorktreeRepositoryChoices", () => ({
  useWorktreeRepositoryChoices: () => ({ choices, tracksGitRepositories: true, refresh }),
}));

function withChoices(next: typeof choices) {
  choices = next;
  refresh.mockClear();
  return { [Symbol.dispose]: () => (choices = nineChoices) };
}

const project = {
  id: ProjectId.make("project"),
  environmentId: EnvironmentId.make("environment"),
  title: "work",
  workspaceRoot: "/work",
  defaultModelSelection: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  scripts: [],
} satisfies EnvironmentProject;

it("focuses the repository filter when the menu opens from the keyboard", async () => {
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={project}
      draftTarget={DraftId.make("draft")}
      offersBaseBranch
    />,
  );

  screen
    .getByRole("button", { name: /^Repositories in the new worktree/ })
    .element()
    .focus();
  expect(refresh).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  const filter = page.getByPlaceholder("Filter repositories");
  await expect.element(filter).toHaveFocus();
  // A repository may have had its first commit since the folders were read.
  expect(refresh).toHaveBeenCalledOnce();
  await userEvent.keyboard("repo-9");
  await expect.element(filter).toHaveValue("repo-9");
  await expect.element(page.getByRole("menuitemcheckbox")).toHaveTextContent("repo-9");
});

it("keeps Unicode whitespace in the base branch while trimming ASCII padding", async () => {
  setWorktreeBaseBranch(project, "");
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={project}
      draftTarget={DraftId.make("draft")}
      offersBaseBranch
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: /^Repositories in the new worktree/ }));
  const baseBranch = page.getByRole("textbox", { name: "Base branch" });

  await userEvent.fill(baseBranch, "  release\u00a0  ");
  await expect.element(baseBranch).toHaveValue("release\u00a0");
  expect(readWorktreeBaseBranch(project)).toBe("release\u00a0");
});

// Its own project: the ticks this test leaves remembered must not reach the others.
const monorepoProject = { ...project, id: ProjectId.make("monorepo") };

/** What the chat view's send reads, here while the project's folders are not loaded. */
function Launch() {
  return (
    <output>{JSON.stringify(useNewWorktreeRepositories(monorepoProject, null, undefined))}</output>
  );
}

it("remembers the folder named for a ticked repository, shows it and sends it", async () => {
  using _choices = withChoices([
    { repositoryPath: "/work/mono", name: "mono" },
    { repositoryPath: "/work/api", name: "api" },
  ]);
  await using screen = await render(
    <>
      <WorktreeRepositoriesControl
        project={monorepoProject}
        draftTarget={DraftId.make("draft")}
        offersBaseBranch={false}
      />
      <Launch />
    </>,
  );
  const control = screen.getByRole("button", { name: /^Repositories in the new worktree/ });

  await userEvent.click(control);
  const folder = page.getByRole("textbox", { name: "Folder of mono to work in" });
  await userEvent.fill(folder, "projects/app");
  await expect.element(control).toHaveTextContent("All repositories · projects/app");
  await expect
    .element(
      page.getByText(
        JSON.stringify([{ path: "/work/mono", folder: "projects/app" }, { path: "/work/api" }]),
      ),
    )
    .toBeInTheDocument();

  // Padding alone names no folder.
  await userEvent.fill(folder, " ");
  await expect.element(control).not.toHaveTextContent("·");

  await userEvent.fill(folder, "");
  await expect.element(control).not.toHaveTextContent("projects/app");
});

it("re-reads the folders while no repository has a commit", async () => {
  using _choices = withChoices(null);
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={project}
      draftTarget={DraftId.make("draft")}
      offersBaseBranch
    />,
  );
  expect(refresh).not.toHaveBeenCalled();

  // A read that started before the first commit can answer after the picker was offered.
  choices = [];
  await screen.rerender(
    <WorktreeRepositoriesControl
      project={{ ...project }}
      draftTarget={DraftId.make("draft")}
      offersBaseBranch
    />,
  );
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.container.textContent).toBe("");
  // Returning to the window re-reads them through the chat view's revalidateOnReturn.
});
