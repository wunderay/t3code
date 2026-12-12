import { expect, it, vi } from "vite-plus/test";
import { makeThreadShellFixture } from "../../test-fixtures";
import { offerWorktreeRemoval } from "./offerWorktreeRemoval";

const state = vi.hoisted(() => ({
  query: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  executeAtomQuery: state.query,
  runAtomCommand: state.remove,
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (key: string) => (key === "project" ? { workspaceRoot: "/repo" } : true),
  },
}));
vi.mock("../../state/projects", () => ({ environmentProjects: { projectAtom: () => "project" } }));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { worktreeThreadIds: () => null },
}));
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
