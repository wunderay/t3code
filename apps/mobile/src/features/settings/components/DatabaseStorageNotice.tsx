import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  databaseReclaimMinutes,
  type DatabaseStorageStatus,
  type EnvironmentId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { useFormattingLocale } from "../../../i18n/formattingLocale";
import { copyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SettingsTarget } from "../settings-environment-filter";
import { ListActionRow as SettingsActionRow } from "../../../components/ui/ListActionRow";
import { SettingsError } from "../ProviderSettingsPage";
import { SettingsSection } from "./SettingsSection";

/**
 * Offers to reclaim the space on every machine whose database still holds at least 1 GiB of freed
 * pages, or the `t3 doctor` command where the server cannot restart itself or this session may not.
 */
export function DatabaseStorageNotice({
  targets,
}: {
  readonly targets: readonly SettingsTarget[];
}) {
  const gt = useGT();
  const recommendations = useAtomValue(
    serverEnvironment.databaseCompactionRecommendations(
      JSON.stringify(targets.map((target) => target.environmentId)),
    ),
  );
  const preferences = useAtomValue(mobilePreferencesAtom);
  const updatePreferences = useAtomCommand(saveMobilePreferences);
  const dismissed = AsyncResult.isSuccess(preferences)
    ? (preferences.value.dismissedDatabaseStorageNotices ?? [])
    : [];
  const visible = recommendations.filter(
    (recommendation) => !dismissed.includes(recommendation.environmentId),
  );
  if (visible.length === 0) return null;
  return (
    <SettingsSection
      title={gt`Reclaim database space`}
      footer={gt`These databases still hold space freed by history cleanup. Reclaiming restarts T3 Code on that machine. Where it cannot restart itself, run the command there instead; quit the desktop app first if it hosts the environment.`}
    >
      {visible.map(({ environmentId, status }) => (
        <DatabaseRow
          key={environmentId}
          environmentId={environmentId}
          label={targets.find((target) => target.environmentId === environmentId)?.label ?? ""}
          status={status}
        />
      ))}
      <SettingsActionRow
        icon="xmark"
        label={gt`Dismiss`}
        onPress={() => {
          void updatePreferences({
            transform: (current) => ({
              dismissedDatabaseStorageNotices: [
                ...new Set([
                  ...(current.dismissedDatabaseStorageNotices ?? []),
                  ...visible.map((recommendation) => recommendation.environmentId),
                ]),
              ],
            }),
          });
        }}
      />
    </SettingsSection>
  );
}

function DatabaseRow(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: DatabaseStorageStatus;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, label, status } = props;
  const allowed = useAtomValue(
    serverEnvironment.reclaimDatabaseSpace.permissionAtom(environmentId),
  );
  const reclaim = useAtomCommand(serverEnvironment.reclaimDatabaseSpace, { reportFailure: false });
  const [requested, setRequested] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gib = new Intl.NumberFormat(useFormattingLocale(), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const amount = gt`${{ size: gib.format(status.reclaimableBytes / 1024 ** 3) }} GiB`;
  if (status.canReclaim !== true || !allowed) {
    return (
      <SettingsActionRow
        icon="doc.on.doc"
        label={label}
        description={status.compactCommand}
        detail={amount}
        onPress={() => copyTextWithHaptic(status.compactCommand, { target: "command" })}
      />
    );
  }
  // A failed repair reports back after the restart, which ends the wait.
  const restarting = requested && status.reclaimFailure === undefined;
  const minutes = databaseReclaimMinutes(status);
  const start = async () => {
    setRequested(true);
    setError(null);
    const result = await reclaim({ environmentId, input: {} });
    if (result._tag === "Success") {
      setNotice(
        gt`T3 Code on ${{ environment: label }} restarts and is back in about ${{ minutes }} min.`,
      );
      return;
    }
    setRequested(false);
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (errorDisplayMessage(failure, messages) ?? failure.message)
        : gt`Could not reclaim space on ${{ environment: label }}`,
    );
  };
  return (
    <View>
      <SettingsActionRow
        icon="internaldrive"
        label={
          restarting ? gt`Restarting…` : gt`Reclaim ${{ amount }} on ${{ environment: label }}`
        }
        description={
          notice ??
          (status.reclaimFailure === undefined
            ? gt`Restarts T3 Code there. It will be offline for about ${{ minutes }} min.`
            : gt`The last attempt failed: ${{ reason: status.reclaimFailure }}`)
        }
        disabled={restarting}
        onPress={() =>
          Dialog.confirm({
            title: gt`Reclaim ${{ amount }} on ${{ environment: label }}?`,
            message: gt`T3 Code on ${{ environment: label }} stops, rebuilds its database, and starts again. It will be offline for about ${{ minutes }} min. Running agents stop when it restarts.`,
            confirmText: gt`Restart and reclaim`,
            destructive: true,
            onConfirm: () => void start(),
          })
        }
      />
      <SettingsError message={error} />
    </View>
  );
}
