import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  WorktreeLayoutCommand,
  WorktreeLayoutCommandKind,
} from "@t3tools/contracts/workspaceFolders";
import { getMessages, msg, type M } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { filesystemEnvironment } from "../../state/filesystem";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { worktreeLayoutApprovalStep } from "./worktreeLayoutApproval.logic";

export const WORKTREE_LAYOUT_COMMAND_LABELS: Record<WorktreeLayoutCommandKind, string> = {
  create: msg("Runs when a worktree thread starts, and when its folder is restored"),
  remove: msg("Runs when a thread's worktree is removed"),
};

export type WorktreeLayoutApprovalOutcome =
  | { readonly status: "proceed" }
  | { readonly status: "cancelled" }
  | { readonly status: "blocked"; readonly message: string };

function askToApprove(
  projectTitle: string,
  commands: ReadonlyArray<WorktreeLayoutCommand>,
  m: M,
): Promise<boolean> {
  const listed = commands
    .map((command) => `${m(WORKTREE_LAYOUT_COMMAND_LABELS[command.kind])}:\n${command.command}`)
    .join("\n\n");
  return new Promise((resolve) => {
    Dialog.confirm({
      title: m(msg("Let this project run its worktree commands?")),
      message: `${m(
        msg`${{ project: projectTitle }} sets up worktree threads with its own commands from t3.json. They run on this environment's machine with your permissions, outside any agent sandbox. You are asked again whenever their text changes.`,
      )}\n\n${listed}`,
      confirmText: m(msg("Approve and continue")),
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

/**
 * Before a worktree thread starts, or its preparation is retried: shows the project's layout
 * commands that are not approved as written and records the approval. The server refuses
 * unapproved commands either way, so a read that fails lets the request go on to that answer.
 */
export async function ensureWorktreeLayoutApproved(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
}): Promise<WorktreeLayoutApprovalOutcome> {
  const { environmentId, projectId } = input;
  if (!readEnvironmentScope(environmentId, AuthFilesystemReadScope)) return { status: "proceed" };
  const read = await runAtomCommand(
    appAtomRegistry,
    filesystemEnvironment.readLayoutCommands,
    { environmentId, input: { projectId } },
    { reportFailure: false, reportDefect: false },
  );
  if (read._tag !== "Success") return { status: "proceed" };
  const m = await getMessages();
  const policy = appAtomRegistry.get(
    serverEnvironment.configValueAtom(environmentId),
  )?.managedPolicy;
  const next = worktreeLayoutApprovalStep({
    commands: read.value.commands,
    policyDenied: managedCapabilityDenial(policy, "worktreeLayoutCommands", m) !== undefined,
    canApprove: readEnvironmentScope(environmentId, AuthTerminalOperateScope),
  });
  if (next.step === "proceed") return { status: "proceed" };
  if (next.step === "blocked") {
    return {
      status: "blocked",
      message: m(
        msg(
          "This project sets up worktrees with its own command, which nobody has approved as it is written now. This connection cannot approve it: approve it from a client that can use the terminal.",
        ),
      ),
    };
  }
  if (!(await askToApprove(input.projectTitle, next.commands, m))) return { status: "cancelled" };
  const approved = await runAtomCommand(
    appAtomRegistry,
    filesystemEnvironment.approveLayoutCommands,
    {
      environmentId,
      input: {
        projectId,
        approvals: next.commands.map(({ kind, command }) => ({ kind, command })),
      },
    },
    { reportFailure: false },
  );
  if (approved._tag !== "Success") {
    const error = squashAtomCommandFailure(approved);
    return {
      status: "blocked",
      message:
        error instanceof Error
          ? error.message
          : m(msg("Could not approve the worktree layout command.")),
    };
  }
  return { status: "proceed" };
}
