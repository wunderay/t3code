import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthFilesystemReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type {
  WorktreeLayoutCommand,
  WorktreeLayoutCommandKind,
} from "@t3tools/contracts/workspaceFolders";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { WORKTREE_LAYOUT_COMMAND_LABELS } from "../threads/worktreeLayoutApproval";
import { SettingsSection } from "./components/SettingsSection";

const COMMAND_TITLES: Record<WorktreeLayoutCommandKind, string> = {
  create: msg("Create command"),
  remove: msg("Remove command"),
};

/** The `worktreeLayout` commands a checkout's `t3.json` declares, and whether they may run. */
export function ProjectWorktreeLayoutSection(props: {
  readonly member: EnvironmentProject;
  readonly title: string;
}) {
  const { member } = props;
  const gt = useGT();
  const m = useMessages();
  const canRead = useEnvironmentScope(member.environmentId, AuthFilesystemReadScope);
  const canApprove = useEnvironmentScope(member.environmentId, AuthTerminalOperateScope);
  const { environments } = useEnvironments();
  const connected =
    environments.find((entry) => entry.environmentId === member.environmentId)?.connection.phase ===
    "connected";
  const policyDenial = managedCapabilityDenial(
    useEnvironmentServerConfig(member.environmentId)?.managedPolicy,
    "worktreeLayoutCommands",
    m,
  );
  const query = useEnvironmentQuery(
    canRead
      ? filesystemEnvironment.layoutCommands({
          environmentId: member.environmentId,
          input: { projectId: member.id },
        })
      : null,
  );
  const approve = useAtomCommand(filesystemEnvironment.approveLayoutCommands, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const commands = query.data?.commands ?? [];
  // A failed first read is not a project without commands.
  if (query.data === null && query.error !== null) {
    return (
      <SettingsSection title={props.title}>
        <View className="flex-row items-center gap-3 p-4">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base text-foreground">
              <T>Could not load the worktree layout commands</T>
            </Text>
            <Text className="text-sm text-foreground-muted">{query.error}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={query.refresh}
            className="rounded-full border border-border bg-card px-3 py-1.5"
          >
            <Text className="font-t3-medium text-xs text-foreground">
              <T>Retry</T>
            </Text>
          </Pressable>
        </View>
      </SettingsSection>
    );
  }
  // Most projects declare none, and then there is nothing to show.
  if (commands.length === 0) return null;

  // Approving sends the text on screen, so a file that changed since is not approved unseen.
  const save = async (command: WorktreeLayoutCommand, approved: boolean) => {
    setSaving(true);
    const result = await approve({
      environmentId: member.environmentId,
      input: {
        projectId: member.id,
        approvals: [{ kind: command.kind, command: approved ? command.command : null }],
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        approved ? gt`Could not approve the command` : gt`Could not revoke the approval`,
        error instanceof Error ? error.message : undefined,
      );
    }
    query.refresh();
  };
  const confirmRevoke = (command: WorktreeLayoutCommand) =>
    Dialog.confirm({
      title: gt`Revoke approval?`,
      message: gt`New worktree threads in this project cannot start until someone approves the command again.`,
      confirmText: gt({ context: "verb, withdraws an approval" })`Revoke`,
      destructive: true,
      onConfirm: () => void save(command, false),
    });

  return (
    <SettingsSection
      title={props.title}
      footer={
        policyDenial ??
        (canApprove
          ? gt`These commands from t3.json set up worktree threads. They run on this environment's machine with your permissions, and only as approved here: a command whose text changes needs approval again.`
          : gt`This connection cannot approve commands. Use a client that can use the terminal.`)
      }
    >
      {commands.map((command, index) => (
        <View
          key={command.kind}
          className={index === 0 ? "gap-2 p-4" : "gap-2 border-t border-border-subtle p-4"}
        >
          <View className="flex-row items-center gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-base text-foreground">{m(COMMAND_TITLES[command.kind])}</Text>
              <Text className="text-sm text-foreground-muted">
                {policyDenial !== undefined
                  ? gt({ context: "worktree layout command state" })`Off`
                  : command.approved
                    ? gt({ context: "worktree layout command state" })`Approved`
                    : gt`Needs approval`}
                {" · "}
                {m(WORKTREE_LAYOUT_COMMAND_LABELS[command.kind])}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                command.approved
                  ? gt`Revoke approval of the ${{ kind: command.kind }} command`
                  : gt`Approve the ${{ kind: command.kind }} command`
              }
              disabled={
                !canApprove ||
                !connected ||
                saving ||
                query.isPending ||
                (!command.approved && policyDenial !== undefined)
              }
              onPress={() => (command.approved ? confirmRevoke(command) : void save(command, true))}
              className="rounded-full border border-border bg-card px-3 py-1.5 disabled:opacity-40"
            >
              <Text
                className={
                  command.approved
                    ? "font-t3-medium text-xs text-danger-foreground"
                    : "font-t3-medium text-xs text-foreground"
                }
              >
                {command.approved ? (
                  <T context="verb, withdraws an approval">Revoke</T>
                ) : (
                  <T context="verb">Approve</T>
                )}
              </Text>
            </Pressable>
          </View>
          <Text selectable className="font-mono text-xs text-foreground-secondary">
            {command.command}
          </Text>
        </View>
      ))}
    </SettingsSection>
  );
}
