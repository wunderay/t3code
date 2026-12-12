import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  isManagedSettingPath,
  type ThreadIsolationOverride,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { msg, useGT, useMessages } from "gt-react";
import { ShieldIcon, TriangleAlertIcon } from "lucide-react";
import { IsolationControls } from "./IsolationControls";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingResetButton, SettingsSearchTarget, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { threadIsolationStatusText, useLatestEdit } from "./ThreadIsolationPolicyFields";

export function ThreadIsolationSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // What isolated threads may reach and receive is the owner's: providers authority too.
  const canWrite = useEnvironmentScope(environmentId, AuthProvidersManageScope) && canWriteSettings;
  const enabled = settings.threadIsolation;
  const policy = settings.threadIsolationPolicy;
  const { value, edit } = useLatestEdit<ThreadIsolationOverride>(
    policy,
    (next, previous, options) => {
      const patch = Object.fromEntries(
        Object.entries(next).filter(
          ([field, entry]) =>
            !Equal.equals(entry, previous[field as keyof ThreadIsolationOverride]),
        ),
      );
      updateSettings({ threadIsolationPolicy: patch }, options);
    },
  );
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const config = useServerConfigs().get(environmentId);
  const status = config?.threadIsolation;
  const isolationLocked = isManagedSettingPath(config?.managedPolicy, "threadIsolation");
  const backendLocked = isManagedSettingPath(
    config?.managedPolicy,
    "threadIsolationPolicy.backend",
  );
  const canOptOut = !isolationLocked;
  const unavailable = (["srt", "docker"] as const).flatMap((backend) => {
    const reason = status?.[backend].unavailable;
    return reason === undefined
      ? []
      : [(backend === "srt" ? "srt" : "Docker") + ": " + reason + "."];
  });
  const runtimeStatus = status ? (
    <div className="my-2 flex items-start gap-2 rounded-lg bg-muted/50 p-3 text-xs leading-relaxed">
      {status.backend === null ? (
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
      ) : (
        <span className="mt-1.5 size-2 shrink-0 rounded-full bg-success" />
      )}
      <div className="min-w-0 flex-1 space-y-1 break-words">
        <p>{threadIsolationStatusText(status, m)}</p>
        {unavailable.length > 0 && status.backend !== null ? (
          <p className="text-muted-foreground">{unavailable.join(" ")}</p>
        ) : null}
        {status.canSetUp ? (
          <ThreadIsolationMachineButton environmentId={environmentId} action="setUp" />
        ) : null}
        {status.canRemove ? (
          <ThreadIsolationMachineButton environmentId={environmentId} action="remove" />
        ) : null}
      </div>
    </div>
  ) : null;
  const needsAttention =
    status &&
    (status.backend === null ||
      status.canSetUp ||
      status.canRemove ||
      Object.keys(status.threads ?? {}).length > 0 ||
      Object.keys(status[status.backend].notIsolated).length > 0);
  return (
    <SettingsSection
      id="isolation"
      title={gt`Thread isolation`}
      icon={<ShieldIcon aria-hidden className="size-4" />}
    >
      <SettingsSearchTarget {...searchableSetting("thread-isolation")} className="p-4">
        <IsolationControls
          environmentId={environmentId}
          policy={policy}
          value={value}
          edit={edit}
          enabled={enabled}
          canOptOut={canOptOut}
          disabled={!canWrite || (!enabled && isolationLocked)}
          backendLocked={backendLocked}
          onEnabledChange={(threadIsolation, requireIsolation) =>
            updateSettings({
              threadIsolation,
              ...(threadIsolation && requireIsolation !== policy.refuseUnisolated
                ? { threadIsolationPolicy: { refuseUnisolated: requireIsolation } }
                : {}),
            })
          }
          resetDefault={
            canOptOut && enabled !== DEFAULT_UNIFIED_SETTINGS.threadIsolation ? (
              <SettingResetButton
                disabled={!canWrite}
                ariaLabel={gt`Reset thread isolation to default`}
                onClick={() =>
                  updateSettings({ threadIsolation: DEFAULT_UNIFIED_SETTINGS.threadIsolation })
                }
              />
            ) : null
          }
          notice={
            enabled && status ? (
              <>
                {status.bridge ? (
                  <p className="text-xs text-warning-foreground">{gt`The Windows bridge prepared before srt applies only the defaults below: any other choice stops Claude and Codex threads until it is reset, or until srt is set up.`}</p>
                ) : null}
                {needsAttention ? runtimeStatus : null}
              </>
            ) : null
          }
          runtimeStatus={needsAttention ? null : runtimeStatus}
        />
      </SettingsSearchTarget>
    </SettingsSection>
  );
}

const MACHINE_ACTIONS = {
  setUp: {
    label: msg({ context: "button, sets up the sandbox runtime" })`Set up`,
    undone: msg("srt was not set up"),
    failed: msg("Could not set up srt"),
  },
  remove: {
    label: msg({ context: "button, removes the sandbox runtime" })`Remove`,
    undone: msg("srt was not removed"),
    failed: msg("Could not remove srt"),
  },
} as const;

/**
 * srt's one-time setup on the environment's machine, or its removal: each asks there for an
 * administrator.
 */
function ThreadIsolationMachineButton({
  environmentId,
  action,
}: {
  readonly environmentId: EnvironmentId;
  readonly action: keyof typeof MACHINE_ACTIONS;
}) {
  const command =
    action === "setUp"
      ? serverEnvironment.setUpThreadIsolation
      : serverEnvironment.removeThreadIsolation;
  const gt = useGT();
  const m = useMessages();
  const runCommand = useAtomCommand(command);
  const allowed = useAtomValue(command.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const text = MACHINE_ACTIONS[action];
  const run = async () => {
    setPending(true);
    const result = await runCommand({ environmentId, input: {} }).finally(() => setPending(false));
    if (result._tag === "Success") {
      if (result.value.outcome === "cancelled") {
        toastManager.add({
          type: "warning",
          title: m(text.undone),
          description: gt`The administrator prompt was dismissed. Nothing changed.`,
        });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: m(text.failed),
        description: String(squashAtomCommandFailure(result)),
      });
    }
  };
  return (
    <Button size="xs" variant="outline" disabled={!allowed || pending} onClick={() => void run()}>
      {pending ? gt`Waiting for the administrator prompt…` : m(text.label)}
    </Button>
  );
}
