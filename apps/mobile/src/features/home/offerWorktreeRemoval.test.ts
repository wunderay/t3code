import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { makeThreadShellFixture } from "../../test-fixtures";
import { offerWorktreeRemoval } from "./offerWorktreeRemoval";

const state = vi.hoisted(() => ({
  query: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(),
  worktreeOnDelete: false,
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  executeAtomQuery: state.query,
  runAtomCommand: state.remove,
  squashAtomCommandFailure: ({ cause }: { cause: unknown }) => cause,
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (key: string) =>
      key === "project"
        ? { workspaceRoot: "/repo" }
        : key === "config"
          ? {
              settings: {
                ...DEFAULT_SERVER_SETTINGS,
                storageCleanup: {
                  ...DEFAULT_SERVER_SETTINGS.storageCleanup,
                  worktreeOnDelete: state.worktreeOnDelete,
                },
              },
            }
          : true,
  },
}));
vi.mock("../../state/projects", () => ({ environmentProjects: { projectAtom: () => "project" } }));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { worktreeThreadIds: () => null },
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { configValueAtom: () => "config" } }));
vi.mock("../../state/vcs", () => ({
  vcsEnvironment: { removeWorktree: { permissionAtom: () => "permission" } },
}));
vi.mock("../../state/query", () => ({ formatEnvironmentQueryError: () => "error" }));
vi.mock("../../components/ui/Dialog", () => ({ alert: state.alert, confirm: state.confirm }));

it("keeps the worktree on failed reads and when another thread takes it while confirmation is open", async () => {
  const thread = makeThreadShellFixture({});
  const empty = { _tag: "Success", value: { threadIds: [] } };
  state.query
    .mockResolvedValueOnce({ _tag: "Failure" })
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({ _tag: "Success", value: { threadIds: ["new"] } });
  await offerWorktreeRemoval(thread, "/task");
  expect(state.confirm).not.toHaveBeenCalled();
  await offerWorktreeRemoval(thread, "/task");
  const blocked = new Promise<void>((resolve) =>
    state.alert.mockImplementationOnce(() => resolve()),
  );
  state.confirm.mock.calls[0]?.[0].onConfirm();
  await blocked;
  expect(state.remove).not.toHaveBeenCalled();
});

it("does not ask when the server removes the worktree itself", async () => {
  state.confirm.mockClear();
  state.query.mockResolvedValue({ _tag: "Success", value: { threadIds: [] } });
  for (const automatic of [true, false]) {
    state.worktreeOnDelete = automatic;
    await offerWorktreeRemoval(makeThreadShellFixture({}), "/task");
    expect(state.confirm).toHaveBeenCalledTimes(automatic ? 0 : 1);
  }
});

it("forces a refused removal only after showing the server's reason", async () => {
  state.worktreeOnDelete = false;
  state.query.mockResolvedValue({ _tag: "Success", value: { threadIds: [] } });
  state.remove.mockReset();
  state.confirm.mockReset();
  state.alert.mockReset();
  const cause = { _tag: "GitCommandError", detail: "untracked files: notes.txt" };
  state.remove.mockResolvedValue({ _tag: "Failure", cause });
  await offerWorktreeRemoval(makeThreadShellFixture({}), "/task");
  state.confirm.mock.calls[0]?.[0].onConfirm();
  await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledTimes(2));
  const question = state.confirm.mock.calls[1]?.[0];
  expect(question.message).toContain("untracked files: notes.txt");
  expect(question.confirmText).toBe("Delete anyway");
  expect(state.alert).not.toHaveBeenCalled();

  question.onConfirm();
  await vi.waitFor(() => expect(state.alert).toHaveBeenCalledOnce());
  expect(state.confirm).toHaveBeenCalledTimes(2);
  expect(state.remove.mock.calls.map((call) => call[2].input.force)).toEqual([false, true]);
});
