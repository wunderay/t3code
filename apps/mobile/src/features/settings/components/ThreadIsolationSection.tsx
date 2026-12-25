import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  BACKEND_CHOICES,
  FALLBACK_DESCRIPTION,
  NETWORK_CHOICES,
  NETWORK_DESCRIPTIONS,
  threadIsolationStatusText,
} from "@t3tools/client-runtime/threadIsolation";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsError, useEnvironmentSettingsWrite } from "../ProviderSettingsPage";
import type { SettingsTarget } from "../settings-environment-filter";
import {
  isolationMode,
  isolationModePatch,
  isolationNeedsAttention,
  unavailableBackends,
} from "../thread-isolation-settings";
import { IsolationAccessFields } from "./IsolationAccessFields";
import { IsolationGroups } from "./IsolationGroups";
import { SettingsSection } from "./SettingsSection";

/**
 * Thread isolation of one environment, as web's Off / On with network access and
 * the sandbox runtime, and srt's setup on its machine.
 */
export function ThreadIsolationSection(props: {
  readonly target: SettingsTarget;
  /** Names the environment when several are shown. */
  readonly showLabel: boolean;
  readonly confirmEnvironmentChange?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, serverConfig, label } = props.target;
  const settings = serverConfig.settings;
  const status = serverConfig.threadIsolation;
  const enabled = settings.threadIsolation;
  const policy = settings.threadIsolationPolicy;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // What isolated threads may reach and receive is the owner's: providers authority too.
  const canWrite = useEnvironmentScope(environmentId, AuthProvidersManageScope) && canWriteSettings;
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const isolationLocked = isManagedSettingPath(serverConfig.managedPolicy, "threadIsolation");
  const backendLocked = isManagedSettingPath(
    serverConfig.managedPolicy,
    "threadIsolationPolicy.backend",
  );
  const disabled = !canWrite || pending || (!enabled && isolationLocked);
  const mode = isolationMode(enabled);
  const modes = [
    { value: "off", label: gt`Off`, disabled: isolationLocked },
    { value: "on", label: gt`On`, disabled: false },
  ] as const;
  const unavailable = unavailableBackends(status);
  const statusLine =
    enabled && status
      ? [
          threadIsolationStatusText(status, messages),
          status.backend !== null && unavailable.length > 0 ? unavailable.join(" ") : null,
        ]
          .filter(Boolean)
          .join(" ")
      : null;
  const attention = status !== undefined && isolationNeedsAttention(status);
  const title = gt`Thread isolation`;
  return (
    <>
      <SettingsSection
        title={props.showLabel ? `${title} · ${label}` : title}
        footer={[
          enabled ? messages(FALLBACK_DESCRIPTION.refuse) : gt`New sessions run without isolation.`,
          enabled && status?.bridge
            ? gt`The Windows bridge prepared before srt applies only the defaults below: any other choice stops Claude and Codex threads until it is reset, or until srt is set up.`
            : null,
          attention ? statusLine : null,
        ]
          .filter(Boolean)
          .join("\n\n")}
      >
        {modes.map((choice, index) => (
          <ListChoiceRow
            key={choice.value}
            label={choice.label}
            selected={mode === choice.value}
            separated={index > 0}
            disabled={disabled || choice.disabled}
            onPress={() => {
              const patch = isolationModePatch(choice.value, enabled);
              if (patch === null) return;
              if (props.confirmEnvironmentChange) {
                Dialog.alert(
                  gt`Change isolation for ${{ environment: label }}?`,
                  gt`New sessions across all threads will use this default.`,
                  [
                    { text: gt`Cancel`, style: "cancel" },
                    { text: choice.label, onPress: () => void write(patch) },
                  ],
                );
              } else void write(patch);
            }}
          />
        ))}
        {enabled && status?.canSetUp ? (
          <MachineActionRow environmentId={environmentId} environmentLabel={label} action="setUp" />
        ) : null}
        {enabled && status?.canRemove ? (
          <MachineActionRow
            environmentId={environmentId}
            environmentLabel={label}
            action="remove"
          />
        ) : null}
        <SettingsError message={error} />
      </SettingsSection>
      {enabled ? (
        <>
          <SettingsSection
            title={gt`Network access`}
            footer={[
              messages(NETWORK_DESCRIPTIONS[policy.network]),
              policy.network === "listed" ? policy.hosts.join(", ") : null,
            ]
              .filter(Boolean)
              .join("\n\n")}
          >
            {NETWORK_CHOICES.map((choice, index) => (
              <ListChoiceRow
                key={choice.value}
                label={messages(choice.label)}
                selected={policy.network === choice.value}
                separated={index > 0}
                disabled={
                  !canWrite ||
                  pending ||
                  isManagedSettingPath(serverConfig.managedPolicy, "threadIsolationPolicy.network")
                }
                onPress={() => void write({ threadIsolationPolicy: { network: choice.value } })}
              />
            ))}
          </SettingsSection>
          <IsolationAccessFields
            policy={policy}
            disabled={(key) =>
              !canWrite ||
              pending ||
              isManagedSettingPath(serverConfig.managedPolicy, "threadIsolationPolicy." + key)
            }
            onChange={(threadIsolationPolicy) => void write({ threadIsolationPolicy })}
          />
          <IsolationGroups
            config={serverConfig}
            chosen={policy.groups}
            disabled={
              !canWrite ||
              pending ||
              isManagedSettingPath(serverConfig.managedPolicy, "threadIsolationPolicy.groups")
            }
            onChange={(groups) => void write({ threadIsolationPolicy: { groups } })}
            write={(patch) => void write(patch)}
          />
          <SettingsSection
            title={gt`Sandbox runtime`}
            footer={[
              policy.backend === "automatic" ? gt`Auto tries srt first, then Docker.` : null,
              attention ? null : statusLine,
            ]
              .filter(Boolean)
              .join("\n\n")}
          >
            {BACKEND_CHOICES.map((choice, index) => (
              <ListChoiceRow
                key={choice.value}
                label={messages(choice.label)}
                selected={policy.backend === choice.value}
                separated={index > 0}
                disabled={!canWrite || pending || backendLocked}
                onPress={() => void write({ threadIsolationPolicy: { backend: choice.value } })}
              />
            ))}
          </SettingsSection>
        </>
      ) : null}
    </>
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

/** srt's one-time setup on the environment's machine, or its removal: each asks there for an administrator. */
function MachineActionRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly action: keyof typeof MACHINE_ACTIONS;
}) {
  const gt = useGT();
  const messages = useMessages();
  const command =
    props.action === "setUp"
      ? serverEnvironment.setUpThreadIsolation
      : serverEnvironment.removeThreadIsolation;
  const run = useAtomCommand(command, { reportFailure: false });
  const allowed = useAtomValue(command.permissionAtom(props.environmentId));
  const [pending, setPending] = useState(false);
  const text = MACHINE_ACTIONS[props.action];
  const start = async () => {
    setPending(true);
    const result = await run({ environmentId: props.environmentId, input: {} });
    setPending(false);
    if (result._tag === "Success") {
      if (result.value.outcome === "cancelled") {
        Dialog.alert(
          messages(text.undone),
          gt`The administrator prompt was dismissed. Nothing changed.`,
        );
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      messages(text.failed),
      failure instanceof Error
        ? (errorDisplayMessage(failure, messages) ?? failure.message)
        : String(failure),
    );
  };
  return (
    <View className="border-t border-border-subtle">
      <ListActionRow
        icon={props.action === "setUp" ? "wrench.and.screwdriver" : "trash"}
        label={pending ? gt`Waiting for the administrator prompt…` : messages(text.label)}
        description={gt`Asks for an administrator on ${{ environment: props.environmentLabel }}.`}
        loading={pending}
        disabled={!allowed || pending}
        onPress={() => void start()}
      />
    </View>
  );
}
