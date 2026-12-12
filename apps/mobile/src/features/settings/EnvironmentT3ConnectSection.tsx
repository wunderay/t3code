import { useAuth } from "@clerk/expo";
import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type EnvironmentId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { cloudLinkStatus } from "../cloud/cloudLinkStatus";
import {
  environmentCloudLinkState,
  unlinkEnvironmentFromCloudCommand,
  updateEnvironmentCloudPreferencesCommand,
} from "../cloud/environmentCloudLink";
import { unlinkedHereOnlyMessage } from "../cloud/linkEnvironment";
import { refreshManagedRelayEnvironments } from "../cloud/managedRelayState";
import { hasCloudPublicConfig, resolveRelayClerkTokenOptions } from "../cloud/publicConfig";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** The environment's T3 Connect link: what it publishes, holds, and lets in, and a way out. */
export function EnvironmentT3ConnectSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const canRead = useEnvironmentScope(props.environmentId, AuthRelayReadScope);
  if (!hasCloudPublicConfig() || !canRead) return null;
  return <ConfiguredT3ConnectSection {...props} />;
}

function ConfiguredT3ConnectSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const messages = useMessages();
  const { getToken, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const canWriteRelay = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const link = useEnvironmentQuery(environmentCloudLinkState({ environmentId, input: null }));
  const relayProviderKind = useAtomValue(relayEnvironmentDiscovery.stateValueAtom).environments.get(
    environmentId,
  )?.environment.endpoint.providerKind;
  const updatePreferences = useAtomCommand(updateEnvironmentCloudPreferencesCommand, {
    reportFailure: false,
  });
  const unlink = useAtomCommand(unlinkEnvironmentFromCloudCommand, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const state = link.data;
  const status = state ? cloudLinkStatus(state, relayProviderKind) : null;
  const linked = status === "tunnel" || status === "publishing";
  // The server refuses preference changes under such a policy; unlinking stays possible.
  const denial = managedCapabilityDenial(config?.managedPolicy, "connect", messages);
  const busy = pending !== null;
  const preferencesDisabled = !canWriteRelay || denial !== undefined || busy;
  const approvalRequired = config?.settings.requireConnectDeviceApproval;

  async function run(key: string, action: () => Promise<string | null>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(key);
    setError(null);
    const message = await action().finally(() => {
      pendingRef.current = false;
      setPending(null);
      link.refresh();
    });
    setError(message);
  }

  function failureText(result: AtomCommandResult<unknown, unknown>) {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
    const cause = squashAtomCommandFailure(result);
    return cause instanceof Error
      ? (thrownErrorMessage(cause, m) ?? cause.message)
      : gt`Could not update ${{ product: "T3 Connect" }}. Try again.`;
  }

  function savePreferences(preferences: {
    readonly publishAgentActivity: boolean;
    readonly holdWebhooksWhileOffline?: boolean;
  }) {
    void run("preferences", async () => {
      if (!readEnvironmentScope(environmentId, AuthRelayWriteScope)) return null;
      const result = await updatePreferences({ environmentId, input: preferences });
      return result._tag === "Success" ? null : failureText(result);
    });
  }

  function unlinkNow() {
    void run("unlink", async () => {
      if (!readEnvironmentScope(environmentId, AuthRelayWriteScope)) return null;
      // Only T3 Connect's own record needs the account; a failed token read still unlinks here.
      const token = isSignedIn
        ? await settlePromise(() => getToken(resolveRelayClerkTokenOptions()))
        : null;
      const clerkToken = token?._tag === "Success" ? (token.value ?? null) : null;
      const result = await unlink({ environmentId, input: { clerkToken } });
      refreshManagedRelayEnvironments();
      if (result._tag !== "Success") return failureText(result);
      return isSignedIn && clerkToken === null ? unlinkedHereOnlyMessage() : null;
    });
  }

  function requestUnlink() {
    Dialog.alert(
      gt`Unlink ${{ environment: props.environmentLabel }} from ${{ product: "T3 Connect" }}?`,
      status === "tunnel"
        ? gt`Devices that reach it through ${{ product: "T3 Connect" }} lose that route, and it stops sending agent activity to notifications and Live Activities.`
        : gt`It stops sending agent activity to notifications and Live Activities.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Unlink`, style: "destructive", onPress: unlinkNow },
      ],
    );
  }

  function saveSetting(patch: ServerSettingsPatch) {
    void run("settings", async () => {
      if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return null;
      const result = await updateSettings({ environmentId, input: { patch } });
      return result._tag === "Success" ? null : failureText(result);
    });
  }

  const description =
    link.error ??
    (status === null
      ? gt`Checking…`
      : status === "tunnel"
        ? gt`Your other devices reach this environment through ${{ product: "T3 Connect" }}.`
        : status === "publishing"
          ? gt`Linked only to send agent activity to notifications and Live Activities. Other devices cannot connect through it.`
          : status === "revoked"
            ? gt`This environment was removed from ${{ product: "T3 Connect" }}. Turn on agent activity in Notifications to link it again.`
            : gt`Not linked. Turn on agent activity in Notifications to link it.`);

  return (
    <SettingsSection title="T3 Connect" footer={denial}>
      <ListRowLayout icon="cloud" label={gt`Status`} description={description} />
      {state && linked ? (
        <SettingsSwitchRow
          icon="bell.badge"
          label={gt`Publish agent activity`}
          subtitle={gt`Send activity to mobile notifications and Live Activities.`}
          value={state.publishAgentActivity}
          disabled={preferencesDisabled}
          onValueChange={(enabled) => {
            // Without a tunnel, the link exists only to publish; turning that off unlinks.
            if (!enabled && status === "publishing") requestUnlink();
            else savePreferences({ publishAgentActivity: enabled });
          }}
        />
      ) : null}
      {state && status === "tunnel" ? (
        <SettingsSwitchRow
          icon="tray.and.arrow.down"
          label={gt`Hold webhooks while offline`}
          subtitle={gt`Keep webhook requests for up to 24 hours while this environment is offline, then deliver them. Off: T3 Connect only forwards requests and stores nothing.`}
          value={state.holdWebhooksWhileOffline ?? false}
          disabled={preferencesDisabled}
          onValueChange={(enabled) =>
            savePreferences({
              publishAgentActivity: state.publishAgentActivity,
              holdWebhooksWhileOffline: enabled,
            })
          }
        />
      ) : null}
      {status === "tunnel" && approvalRequired !== undefined ? (
        <SettingsSwitchRow
          icon="person.fill.checkmark"
          label={gt`Require approval for new devices`}
          subtitle={gt`Devices that sign in to your T3 Connect account wait until someone already connected here approves them.`}
          value={approvalRequired}
          disabled={!canWriteAccess || denial !== undefined || busy}
          onValueChange={(enabled) => saveSetting({ requireConnectDeviceApproval: enabled })}
        />
      ) : null}
      {linked ? (
        <ListActionRow
          icon="xmark"
          label={gt`Unlink from ${{ product: "T3 Connect" }}`}
          tone="danger"
          disabled={!canWriteRelay || busy}
          loading={pending === "unlink"}
          onPress={requestUnlink}
        />
      ) : null}
      {error ? (
        <Text
          selectable
          accessibilityRole="alert"
          className="px-4 pb-3 text-sm text-danger-foreground"
        >
          {error}
        </Text>
      ) : null}
    </SettingsSection>
  );
}
