import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { worktreeRemovalRefusal } from "@t3tools/client-runtime/worktree-deletion";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { getMessages, msg } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry as registry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { vcsEnvironment } from "../../state/vcs";
import { formatEnvironmentQueryError } from "../../state/query";

export async function offerWorktreeRemoval(
  { environmentId, projectId }: EnvironmentThreadShell,
  path: string,
) {
  const project = environmentProjects.projectAtom({ environmentId, projectId });
  const cwd = registry.get(project)?.workspaceRoot;
  if (!cwd || cwd === path) return;
  const config = registry.get(serverEnvironment.configValueAtom(environmentId));
  // The server removes it by itself once nothing uses it.
  if (config && resolveWorktreeCleanup(config.settings, projectId).worktreeOnDelete) return;
  const input = { cwd, path };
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
  const remove = async (force: boolean) => {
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
      { environmentId, input: { ...input, force } },
      { reportFailure: false },
    );
    if (result._tag !== "Failure") return;
    const refusal = force ? null : worktreeRemovalRefusal(squashAtomCommandFailure(result));
    if (refusal === null)
      Dialog.alert(
        m(msg("Could not remove worktree")),
        formatEnvironmentQueryError(result.cause, m),
      );
    else
      Dialog.confirm({
        title: m(msg("Delete the worktree anyway?")),
        message: `${refusal}\n\n${m(msg("Files that are not committed are lost."))}`,
        destructive: true,
        confirmText: m(msg("Delete anyway")),
        onConfirm: () => void remove(true),
      });
  };
  Dialog.confirm({
    title: m(msg("Remove unused worktree?")),
    message: path,
    destructive: true,
    confirmText: m(msg("Remove worktree")),
    onConfirm: () => {
      void remove(false);
    },
  });
}
