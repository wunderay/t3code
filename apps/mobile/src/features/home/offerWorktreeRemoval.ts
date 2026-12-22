import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { getMessages, msg } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry as registry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentProjects } from "../../state/projects";
import { vcsEnvironment } from "../../state/vcs";
import { formatEnvironmentQueryError } from "../../state/query";

export async function offerWorktreeRemoval(
  { environmentId, projectId }: EnvironmentThreadShell,
  path: string,
) {
  const project = environmentProjects.projectAtom({ environmentId, projectId });
  const cwd = registry.get(project)?.workspaceRoot;
  if (!cwd || cwd === path) return;
  const input = { cwd, path, force: false };
  const allowed = vcsEnvironment.removeWorktree.permissionAtom(environmentId, input);
  const vacant = async () => {
    if (!registry.get(allowed)) return false;
    const users = await executeAtomQuery(
      registry,
      orchestrationEnvironment.worktreeThreadIds({
        environmentId,
        input: { worktreePath: path },
      }),
      { refresh: true, reportFailure: false },
    );
    return (
      users._tag === "Success" &&
      users.value.threadIds.length === 0 &&
      registry.get(project)?.workspaceRoot === cwd &&
      registry.get(allowed)
    );
  };
  if (!(await vacant())) return;
  const m = await getMessages();
  const remove = async () => {
    if (!(await vacant())) {
      Dialog.alert(
        m(msg("Worktree kept")),
        m(msg("Could not confirm that the worktree is unused.")),
      );
      return;
    }
    const result = await runAtomCommand(
      registry,
      vcsEnvironment.removeWorktree,
      { environmentId, input },
      { reportFailure: false },
    );
    if (result._tag === "Failure")
      Dialog.alert(
        m(msg("Could not remove worktree")),
        formatEnvironmentQueryError(result.cause, m),
      );
  };
  Dialog.confirm({
    title: m(msg("Remove unused worktree?")),
    message: path,
    destructive: true,
    confirmText: m(msg("Remove worktree")),
    onConfirm: () => {
      void remove();
    },
  });
}
