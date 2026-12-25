import type { WorktreeLayoutCommand } from "@t3tools/contracts/workspaceFolders";

export type WorktreeLayoutApprovalStep =
  | { readonly step: "proceed" }
  | { readonly step: "blocked" }
  | { readonly step: "ask"; readonly commands: ReadonlyArray<WorktreeLayoutCommand> };

/**
 * What a read of a project's layout commands leaves to do before a worktree thread starts. A
 * policy that turns the commands off is the server's to explain, so nothing is asked then.
 */
export function worktreeLayoutApprovalStep(input: {
  readonly commands: ReadonlyArray<WorktreeLayoutCommand>;
  readonly policyDenied: boolean;
  readonly canApprove: boolean;
}): WorktreeLayoutApprovalStep {
  const commands = input.commands.filter((command) => !command.approved);
  if (commands.length === 0 || input.policyDenied) return { step: "proceed" };
  if (!input.canApprove) return { step: "blocked" };
  return { step: "ask", commands };
}
