import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { useNowMinuteMs } from "../../../lib/clock";
import type {
  ServerSettings,
  ServerSettingsPatch,
  WorktreeCleanupRules,
} from "@t3tools/contracts/settings";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsError } from "../ProviderSettingsPage";
import type { SettingsTarget } from "../settings-environment-filter";
import { hasStorageCleanupRules, storageCleanupEntryName } from "../storage-cleanup";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

/** The cleanup rules for ended threads, a run now, and what the last one removed or kept. */
export function StorageCleanupSection(props: {
  readonly targets: readonly SettingsTarget[];
  readonly settings: readonly ServerSettings[];
  readonly disabled: boolean;
  readonly managed: string | undefined;
  readonly write: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const supported = props.targets.filter(
    (target) => target.serverConfig.environment.capabilities.storageCleanupRun === true,
  );
  if (supported.length === 0) return null;
  const rules = props.settings.map((settings) => resolveWorktreeCleanup(settings, null));
  const uniform = (on: (rule: WorktreeCleanupRules) => boolean) => {
    const values = new Set(rules.map(on));
    return values.size === 1 ? [...values][0]! : null;
  };
  const subtitle = (text: string) => [text, props.managed].filter(Boolean).join(" ");
  const disabled = props.disabled || props.managed !== undefined;
  return (
    <SettingsSection
      title={gt`Storage cleanup`}
      footer={gt`Deletes what each machine's cleanup rules allow: old worktrees, browser captures and rotated logs. The other rules are set in Settings on desktop or web.`}
    >
      {props.targets.every(
        (target) => target.serverConfig.environment.capabilities.settledWorktreeCleanup === true,
      ) ? (
        <>
          <SettingsSwitchRow
            icon="trash"
            label={gt`Delete worktrees with deleted threads`}
            subtitle={subtitle(
              gt`Remove unused worktrees when active or archived threads are deleted. The delete confirmation says what happens to local changes.`,
            )}
            value={uniform((rule) => rule.worktreeOnDelete)}
            disabled={disabled}
            onValueChange={(worktreeOnDelete) =>
              props.write({ storageCleanup: { worktreeOnDelete } })
            }
          />
          <View className="border-t border-border-subtle">
            <SettingsSwitchRow
              icon="clock"
              label={gt`Delete settled worktrees`}
              subtitle={subtitle(
                gt`Remove worktrees a day after their thread is settled or archived, or after the days set on desktop or web. Worktrees with local changes are kept.`,
              )}
              value={uniform((rule) => rule.worktreeSettledAfterDays !== null)}
              disabled={disabled}
              onValueChange={(on) =>
                props.write({ storageCleanup: { worktreeSettledAfterDays: on ? 1 : null } })
              }
            />
          </View>
        </>
      ) : null}
      {props.targets.every(
        (target) => target.serverConfig.environment.capabilities.settledWorktreeDiscard === true,
      ) ? (
        <View className="border-t border-border-subtle">
          <SettingsSwitchRow
            icon="trash"
            label={gt`Delete everything of settled threads`}
            subtitle={subtitle(
              gt`Delete the worktree or scratch folder and the local branch two days after their thread is settled or archived, or after the days set on desktop or web. This deletes unpushed commits, uncommitted files and local keys for good. Unpushed local branches of settled threads that were cleaned up earlier are deleted too.`,
            )}
            value={uniform((rule) => rule.worktreeDiscardAfterDays !== null)}
            disabled={disabled}
            onValueChange={(on) =>
              props.write({ storageCleanup: { worktreeDiscardAfterDays: on ? 2 : null } })
            }
          />
        </View>
      ) : null}
      {supported.map((target) => (
        <View key={target.environmentId} className="border-t border-border-subtle">
          <CleanupEnvironmentRows target={target} named={supported.length > 1} />
        </View>
      ))}
    </SettingsSection>
  );
}

function CleanupEnvironmentRows(props: {
  readonly target: SettingsTarget;
  readonly named: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const now = useNowMinuteMs();
  const { environmentId, label } = props.target;
  const query = useEnvironmentQuery(
    serverEnvironment.storageCleanupReport({ environmentId, input: {} }),
  );
  const allowed = useAtomValue(serverEnvironment.runStorageCleanup.permissionAtom(environmentId));
  const run = useAtomCommand(serverEnvironment.runStorageCleanup, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const rules = hasStorageCleanupRules(props.target.serverConfig.settings);
  const report = query.data;
  const when = report ? formatCompactRelativeTime(report.finishedAt, messages, now) : "";
  const bytes = report ? formatBytes(report.bytesFreed) : "";
  const summary = !rules
    ? gt`Turn on a cleanup rule to use this.`
    : report
      ? report.counts.failed > 0
        ? gt`${plural(
            { count: report.counts.failed },
            {
              one: part`Last run ${{ when }} ago. ${{ bytes }} recovered. ${{ count: report.counts.failed }} item couldn't be removed.`,
              other: part`Last run ${{ when }} ago. ${{ bytes }} recovered. ${{ count: report.counts.failed }} items couldn't be removed.`,
            },
          )}`
        : gt`Last run ${{ when }} ago. ${{ bytes }} recovered.`
      : query.error
        ? gt`Could not load the last run.`
        : query.isPending
          ? gt`Loading last run…`
          : gt`Cleanup hasn't run yet.`;

  const start = async () => {
    setPending(true);
    setError(null);
    const result = await run({ environmentId, input: {} });
    setPending(false);
    if (result._tag === "Success") {
      const failed = result.value.entries.find((entry) => entry.outcome === "failed");
      if (failed) setError(gt`Cleanup failed on ${{ label }}: ${{ reason: failed.reason }}`);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (errorDisplayMessage(failure, messages) ?? failure.message)
        : gt`Could not run cleanup on ${{ label }}`,
    );
  };

  return (
    <>
      <ListActionRow
        icon="trash"
        tone="danger"
        label={props.named ? gt`Delete now on ${{ label }}` : gt`Delete now`}
        description={summary}
        loading={pending}
        disabled={!rules || !allowed}
        onPress={() =>
          Dialog.confirm({
            title: gt`Delete now on ${{ label }}?`,
            message: gt`Removes what the cleanup rules allow right away. Deleted worktrees, captures and logs cannot be restored.`,
            confirmText: gt`Delete now`,
            destructive: true,
            onConfirm: () => void start(),
          })
        }
      />
      {report ? (
        <View className="border-t border-border-subtle">
          <ListActionRow
            icon={expanded ? "chevron.up" : "chevron.down"}
            label={expanded ? gt`Hide last run` : gt`Show last run`}
            detail={
              report.counts.failed > 0
                ? gt`${{ removed: report.counts.removed }} removed, ${{ kept: report.counts.kept }} kept, ${{ failed: report.counts.failed }} failed`
                : gt`${{ removed: report.counts.removed }} removed, ${{ kept: report.counts.kept }} kept`
            }
            onPress={() => setExpanded((open) => !open)}
          />
        </View>
      ) : null}
      {expanded && report ? (
        <>
          {report.entries.map((entry, index) => (
            <View
              key={`${entry.path ?? entry.kind}:${entry.threadId ?? index}`}
              className="border-t border-border-subtle"
            >
              <ListRowLayout
                label={storageCleanupEntryName(entry, messages)}
                description={[entry.reason, entry.threadTitle, entry.projectPath]
                  .filter(Boolean)
                  .join(" · ")}
                {...(entry.bytes !== null && entry.outcome !== "failed"
                  ? { detail: formatBytes(entry.bytes) }
                  : {})}
              />
            </View>
          ))}
          {report.entries.length === 0 ? (
            <View className="border-t border-border-subtle">
              <ListRowLayout label={gt`Nothing needed cleanup.`} />
            </View>
          ) : null}
          {report.omittedCount > 0 ? (
            <View className="border-t border-border-subtle">
              <ListRowLayout
                label={gt`${plural(
                  { count: report.omittedCount },
                  {
                    one: part`${{ count: report.omittedCount }} more result.`,
                    other: part`${{ count: report.omittedCount }} more results.`,
                  },
                )}`}
              />
            </View>
          ) : null}
        </>
      ) : null}
      <SettingsError message={error} />
    </>
  );
}
