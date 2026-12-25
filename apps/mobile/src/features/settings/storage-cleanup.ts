import type {
  ServerSettings,
  StorageCleanupReportEntry,
  WorktreeCleanupRules,
} from "@t3tools/contracts/settings";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const worktreeRuleOn = (rules: WorktreeCleanupRules) =>
  rules.worktreeAfterDays !== null ||
  rules.worktreeSettledAfterDays !== null ||
  rules.worktreeDiscardAfterDays !== null ||
  rules.worktreeOnMerge ||
  rules.worktreeOnDelete ||
  rules.worktreeUnchanged;

/** Whether "Delete now" has anything to apply: a rule on for the machine or one of its projects. */
export function hasStorageCleanupRules(settings: ServerSettings): boolean {
  return (
    settings.storageCleanup.browserArtifactsAfterDays !== null ||
    settings.storageCleanup.logsAfterDays !== null ||
    worktreeRuleOn(resolveWorktreeCleanup(settings, null)) ||
    Object.values(settings.projectSettingsOverrides).some(
      (override) =>
        override.worktreeCleanup?.mode === "custom" &&
        worktreeRuleOn(override.worktreeCleanup.rules),
    )
  );
}

/** A cleanup result's name: a project worktree's folder, a loose worktree's path, or its kind. */
export function storageCleanupEntryName(
  entry: StorageCleanupReportEntry,
  resolve: MessageResolver = mSource,
): string {
  if (entry.kind === "logs") return resolve(msg("Rotated logs"));
  if (entry.kind === "browser-artifacts") return resolve(msg("Browser artifacts"));
  const name = entry.threadId === null ? entry.path : entry.path?.split(/[\\/]/).findLast(Boolean);
  return name ?? resolve(msg("Worktrees"));
}
