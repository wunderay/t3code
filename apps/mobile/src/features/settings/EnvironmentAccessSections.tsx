import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSettingsWriteScope,
  type AuthClientSession,
  type AuthConnectDevice,
  type AuthPairingLink,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { allowsPreviewTunnel, isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { isDefaultSettingsSyncMember, isSettingsSyncMember } from "@t3tools/contracts/settings";
import { T, plural, part, useGT, useMessages, type M } from "gt-react-native";
import * as Option from "effect/Option";
import { useRef, useState } from "react";
import { Platform, Share, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { SkeletonRows } from "../../components/ui/Loading";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useNowMinuteMs } from "../../lib/clock";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { authEnvironment } from "../../state/auth";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  usePreparedConnection,
} from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import {
  CLOUD_CONNECT_SESSION_SUBJECT,
  clientSessionDetail,
  clientSessionLabel,
  deviceLabel,
  openPairingLinks,
  pairingLinkScopes,
  pairingLinkUrl,
  type PairingLinkPreset,
  revokeChoices,
  revokingOthersReachesConnectDevices,
  sortClientSessions,
  waitingConnectDevices,
} from "./environment-access";

function failureText(
  result: Parameters<typeof squashAtomCommandFailure>[0],
  fallback: string,
  resolve: M,
) {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? (thrownErrorMessage(error, resolve) ?? error.message) : fallback;
}

/** Pairing links for new devices, and the clients this environment has let in. */
export function EnvironmentAccessSections(props: {
  readonly environmentId: EnvironmentId;
  readonly relayManaged: boolean;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const messages = useMessages();
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settingsSyncSessionIds =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.settingsSyncSessionIds ?? [];
  const access = useEnvironmentQuery(
    canRead ? authEnvironment.accessChanges({ environmentId, input: null }) : null,
  );
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const nowMs = useNowMinuteMs();
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
    // The answer is a credential; keep it out of the console.
    reportDefect: false,
  });
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const revokeOtherClients = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
  });
  const approveConnectDevice = useAtomCommand(authEnvironment.approveConnectDevice, {
    reportFailure: false,
  });
  const revokeConnectDevice = useAtomCommand(authEnvironment.revokeConnectDevice, {
    reportFailure: false,
  });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const setSettingsSyncMember = useAtomCommand(serverEnvironment.setSettingsSyncMember, {
    reportFailure: false,
  });
  // Credentials exist only in the answer to the request that made them, so only this screen
  // can share a link it created.
  const [credentials, setCredentials] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const previewTunnelShown = config?.environment.capabilities.previewTunnelSetting === true;
  if (!canRead && !canWrite && !previewTunnelShown) return null;
  const snapshot = access.data?.type === "snapshot" ? access.data.payload : null;
  const pairingLinks = snapshot ? openPairingLinks(snapshot.pairingLinks, nowMs) : [];
  const clientSessions = snapshot ? sortClientSessions(snapshot.clientSessions) : [];
  const hasOtherClients = clientSessions.some((session) => !session.current);
  const connectDevices = snapshot?.connectDevices ?? [];
  const waitingDevices = snapshot ? waitingConnectDevices(snapshot.pairingLinks, nowMs) : [];
  const pairingDenial = managedCapabilityDenial(config?.managedPolicy, "remoteClients", messages);
  const approvalOff = config?.settings.requireConnectDeviceApproval === false;
  const policy = config?.managedPolicy;
  const previewTunnelDenial =
    managedCapabilityDenial(policy, "previewTunnel", messages) ??
    (policy !== undefined && isManagedSettingPath(policy, "enablePreviewTunnel")
      ? gt`Managed by ${{ organization: policy.organization }}.`
      : undefined);
  const previewTunnelLocked =
    previewTunnelDenial ??
    (canWrite ? undefined : gt`Your session on this environment cannot change its settings.`);

  async function run(key: string, action: () => Promise<void>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(key);
    setError(null);
    await action().finally(() => {
      pendingRef.current = false;
      setPending(null);
    });
  }

  function setPreviewTunnel(enabled: boolean) {
    void run("tunnel", async () => {
      if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
      const result = await updateSettings({
        environmentId,
        input: { patch: { enablePreviewTunnel: enabled } },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setError(failureText(result, gt`Could not change the preview tunnel.`, messages));
      }
    });
  }

  function setTrustTailnet(enabled: boolean) {
    void run("tailnet", async () => {
      if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
      const result = await updateSettings({
        environmentId,
        input: { patch: { trustTailnetDevices: enabled } },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setError(failureText(result, gt`Could not change tailnet trust.`, messages));
      }
    });
  }

  function shareLink(credential: string) {
    const url = pairingLinkUrl({
      httpBaseUrl: prepared?.httpBaseUrl ?? null,
      relayManaged: props.relayManaged,
      credential,
    });
    const content =
      url === null
        ? { message: gt`Pairing code: ${{ code: credential }}` }
        : Platform.OS === "ios"
          ? { url }
          : { message: url };
    Share.share(content).catch((cause: unknown) => {
      console.error("Failed to share pairing link.", cause);
      Dialog.alert(gt`Could not share the link`, gt`Copy the pairing code instead.`);
    });
  }

  async function copyCode(credential: string) {
    if (!(await tryCopyTextWithHaptic(credential, { target: "pairing code" }))) {
      Dialog.alert(gt`Could not copy`, gt`Try again.`);
    }
  }

  function createLink(preset: PairingLinkPreset, label: string) {
    void run("create", async () => {
      const scopes = pairingLinkScopes(preset, (scope) =>
        readEnvironmentScope(environmentId, scope),
      );
      if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
      if (scopes.length === 0) {
        setError(gt`Your session on this environment holds none of the access that link grants.`);
        return;
      }
      const trimmed = label.trim();
      const result = await createPairingCredential({
        environmentId,
        input: { ...(trimmed ? { label: trimmed } : {}), scopes },
      });
      if (result._tag === "Success") {
        const created = result.value;
        setCredentials((current) => new Map(current).set(created.id, created.credential));
        shareLink(created.credential);
      } else if (!isAtomCommandInterrupted(result)) {
        setError(failureText(result, gt`Could not create a pairing link.`, messages));
      }
    });
  }

  function requestLinkName(preset: PairingLinkPreset) {
    Dialog.prompt({
      title: gt`Create pairing link`,
      message: gt`Another device opens the link or enters the code to pair with this environment. It can use it once, before it expires.`,
      placeholder: gt`Device name (optional)`,
      initialValue: "",
      confirmText: gt`Create`,
      onConfirm: (label) => createLink(preset, label),
    });
  }

  function requestCreateLink() {
    if (!canWrite || pairingDenial !== undefined) return;
    Dialog.alert(
      gt`Create pairing link`,
      gt`Standard passes on what this device may do, which can include running terminal commands, changing files and managing other devices' access. Read only lets the new device view threads, files and terminal output.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Read only`, onPress: () => requestLinkName("read-only") },
        {
          text: gt({ context: "standard permission preset" })`Standard`,
          onPress: () => requestLinkName("standard"),
        },
      ],
    );
  }

  function revokeLink(link: AuthPairingLink) {
    void run(`link:${link.id}`, async () => {
      if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
      const result = await revokePairingLink({ environmentId, input: { id: link.id } });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setError(failureText(result, gt`Could not revoke the pairing link.`, messages));
      }
    });
  }

  function answerConnectDevice(link: AuthPairingLink, approve: boolean) {
    void run(`request:${link.id}`, async () => {
      if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
      const result = approve
        ? await approveConnectDevice({ environmentId, input: { pairingLinkId: link.id } })
        : await revokePairingLink({ environmentId, input: { id: link.id } });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setError(
          failureText(
            result,
            approve ? gt`Could not approve the device` : gt`Could not deny the device`,
            messages,
          ),
        );
      }
    });
  }

  async function requireApproval(): Promise<boolean> {
    const result = await updateSettings({
      environmentId,
      input: { patch: { requireConnectDeviceApproval: true } },
    });
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      setError(failureText(result, gt`Could not turn on approval for new devices.`, messages));
    }
    return false;
  }

  function confirmRevoke(title: string, reachesConnect: boolean, revoke: () => Promise<void>) {
    const choices = revokeChoices(reachesConnect, approvalOff);
    Dialog.alert(
      title,
      choices.length > 1
        ? gt`Approval for new devices is off, so a revoked device signed in to your ${{ product: "T3 Connect" }} account can connect again on its own.`
        : undefined,
      [
        { text: gt`Cancel`, style: "cancel" },
        ...choices.map((choice) =>
          choice === "revoke"
            ? { text: gt`Revoke`, style: "destructive" as const, onPress: () => void revoke() }
            : {
                text: gt`Require approval and revoke`,
                style: "destructive" as const,
                onPress: () => void requireApproval().then((ok) => (ok ? revoke() : undefined)),
              },
        ),
      ],
    );
  }

  // Only a member of the host's settings sync group brings other clients in or out of it.
  const syncGroup = { settingsSyncSessionIds };
  const syncViewer = clientSessions.find((session) => session.current);
  function settingsSyncActions(session: AuthClientSession): MenuAction[] {
    if (
      syncViewer === undefined ||
      !isSettingsSyncMember(syncViewer, syncGroup) ||
      session.current ||
      isDefaultSettingsSyncMember(session.subject) ||
      !session.scopes.includes(AuthSettingsWriteScope)
    ) {
      return [];
    }
    return isSettingsSyncMember(session, syncGroup)
      ? [
          {
            id: "sync-out",
            title: gt`Remove from my settings sync`,
            image: "arrow.triangle.2.circlepath",
          },
        ]
      : [
          {
            id: "sync-in",
            title: gt`Include in my settings sync`,
            image: "arrow.triangle.2.circlepath",
          },
        ];
  }

  function setSettingsSync(session: AuthClientSession, included: boolean) {
    void run(`client:${session.sessionId}`, async () => {
      const result = await setSettingsSyncMember({
        environmentId,
        input: { sessionId: session.sessionId, included },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setError(failureText(result, gt`Could not change settings sync.`, messages));
      }
    });
  }

  function requestRevokeClient(session: AuthClientSession) {
    confirmRevoke(
      gt`Revoke ${{ client: clientSessionLabel(session) }}?`,
      session.subject === CLOUD_CONNECT_SESSION_SUBJECT,
      () =>
        run(`client:${session.sessionId}`, async () => {
          if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
          const result = await revokeClient({
            environmentId,
            input: { sessionId: session.sessionId },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            setError(failureText(result, gt`Could not revoke the client.`, messages));
          }
        }),
    );
  }

  function requestRevokeConnectDevice(device: AuthConnectDevice, label: string) {
    confirmRevoke(gt`Revoke ${{ client: label }}?`, true, () =>
      run(`device:${device.proofKeyThumbprint}`, async () => {
        if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
        const result = await revokeConnectDevice({
          environmentId,
          input: { proofKeyThumbprint: device.proofKeyThumbprint },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          setError(failureText(result, gt`Could not revoke the device.`, messages));
        }
      }),
    );
  }

  function requestRevokeOthers() {
    if (!snapshot || !hasOtherClients) return;
    confirmRevoke(
      gt`Revoke all other clients?`,
      revokingOthersReachesConnectDevices(snapshot),
      () =>
        run("others", async () => {
          if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) return;
          const result = await revokeOtherClients({ environmentId, input: null });
          if (result._tag === "Success") {
            Dialog.alert(
              gt`${plural(
                { count: result.value },
                {
                  one: part`Revoked ${{ count: result.value }} client`,
                  other: part`Revoked ${{ count: result.value }} clients`,
                },
              )}`,
              gt`They need a new pairing link to connect again.`,
            );
          } else if (!isAtomCommandInterrupted(result)) {
            setError(failureText(result, gt`Could not revoke the other clients.`, messages));
          }
        }),
    );
  }

  return (
    <>
      {canWrite || previewTunnelShown ? (
        <SettingsSection
          title={gt`Access`}
          footer={
            canWrite
              ? (pairingDenial ??
                gt`Pair a new device with this environment, or sign out every device but this one.`)
              : undefined
          }
        >
          {config && previewTunnelShown ? (
            <SettingsSwitchRow
              icon="globe"
              label={gt`Preview tunnel`}
              subtitle={
                previewTunnelLocked ??
                gt`Lets other devices open this machine's local servers: browser tabs loaded on the device, Open on this device, and port forwarding. Off: browser tabs stream from this machine.`
              }
              value={allowsPreviewTunnel(config)}
              disabled={previewTunnelLocked !== undefined || pending !== null}
              onValueChange={setPreviewTunnel}
            />
          ) : null}
          {config && canWrite && config.environment.capabilities.tailnetPairing === true ? (
            <SettingsSwitchRow
              icon="person.fill.checkmark"
              label={gt`Trust my tailnet devices`}
              subtitle={gt`Your other devices on this tailnet, signed in to Tailscale as you, connect without a pairing code. Tagged devices and other people's devices still need one.`}
              value={config.settings.trustTailnetDevices}
              disabled={pending !== null}
              onValueChange={setTrustTailnet}
            />
          ) : null}
          {canWrite ? (
            <>
              <ListActionRow
                icon="person.badge.plus"
                label={gt`Create pairing link`}
                disabled={pairingDenial !== undefined || pending !== null}
                loading={pending === "create"}
                onPress={requestCreateLink}
              />
              <ListActionRow
                icon="person.fill.xmark"
                label={gt`Revoke other clients`}
                tone="danger"
                disabled={!hasOtherClients || pending !== null}
                loading={pending === "others"}
                onPress={requestRevokeOthers}
              />
            </>
          ) : null}
        </SettingsSection>
      ) : null}
      {error ? (
        <Text selectable accessibilityRole="alert" className="px-2 text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      {canRead ? (
        <SettingsSection title={gt`Authorized clients`}>
          {access.error ? (
            <Text selectable className="p-4 text-sm text-danger-foreground">
              {access.error}
            </Text>
          ) : snapshot === null ? (
            <SkeletonRows label={gt`Loading…`} rows={2} detail className="min-h-18" />
          ) : pairingLinks.length === 0 && clientSessions.length === 0 ? (
            <Text className="p-4 text-sm text-foreground-muted">
              <T>No pairing links or clients.</T>
            </Text>
          ) : null}
          {pairingLinks.map((link) => {
            const credential = credentials.get(link.id);
            const minutesLeft = Math.max(
              1,
              Math.ceil((link.expiresAt.epochMilliseconds - nowMs) / 60_000),
            );
            const actions: MenuAction[] = [
              ...(credential === undefined
                ? []
                : [
                    { id: "share", title: gt`Share link`, image: "square.and.arrow.up" },
                    { id: "copy", title: gt`Copy pairing code`, image: "doc.on.doc" },
                  ]),
              ...(canWrite
                ? [
                    {
                      id: "revoke",
                      title: gt`Revoke`,
                      image: "trash",
                      attributes: { destructive: true },
                    } satisfies MenuAction,
                  ]
                : []),
            ];
            return (
              <AccessRow
                key={link.id}
                label={link.label ?? gt`Pairing link`}
                detail={gt`${plural(
                  { count: minutesLeft },
                  {
                    one: part`Unused · expires in ${{ count: minutesLeft }} minute`,
                    other: part`Unused · expires in ${{ count: minutesLeft }} minutes`,
                  },
                )}`}
                actions={actions}
                scopes={link.scopes}
                busy={pending === `link:${link.id}`}
                onAction={(id) => {
                  if (id === "share" && credential) shareLink(credential);
                  else if (id === "copy" && credential) void copyCode(credential);
                  else if (id === "revoke") revokeLink(link);
                }}
              />
            );
          })}
          {clientSessions.map((session) => (
            <AccessRow
              key={session.sessionId}
              label={clientSessionLabel(session)}
              detail={[
                session.current
                  ? gt`This device`
                  : session.connected
                    ? gt({ context: "client status" })`Connected`
                    : null,
                clientSessionDetail(session),
              ]
                .filter(Boolean)
                .join(" · ")}
              actions={[
                ...settingsSyncActions(session),
                ...(canWrite && !session.current
                  ? [
                      {
                        id: "revoke",
                        title: gt`Revoke`,
                        image: "trash",
                        attributes: { destructive: true as const },
                      },
                    ]
                  : []),
              ]}
              scopes={session.scopes}
              busy={pending === `client:${session.sessionId}`}
              onAction={(id) =>
                id === "revoke"
                  ? requestRevokeClient(session)
                  : setSettingsSync(session, id === "sync-in")
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      {canRead && waitingDevices.length > 0 ? (
        <SettingsSection
          title={gt`Waiting for approval`}
          footer={gt`Devices signed in to your ${{ product: "T3 Connect" }} account that ask to connect. Approve one only if it shows the same code.`}
        >
          {waitingDevices.map((link) => (
            <AccessRow
              key={link.id}
              label={deviceLabel(link.connectDeviceRequest) ?? gt`Unknown device`}
              detail={gt`Code ${{ code: link.connectDeviceRequest.verificationCode }}`}
              actions={
                canWrite
                  ? [
                      { id: "approve", title: gt`Approve`, image: "checkmark" },
                      {
                        id: "deny",
                        title: gt`Deny`,
                        image: "xmark",
                        attributes: { destructive: true },
                      },
                    ]
                  : []
              }
              busy={pending === `request:${link.id}`}
              onAction={(id) => answerConnectDevice(link, id === "approve")}
            />
          ))}
        </SettingsSection>
      ) : null}
      {canRead && connectDevices.length > 0 ? (
        <SettingsSection
          title={gt`${{ product: "T3 Connect" }} devices`}
          footer={gt`Devices signed in to your ${{ product: "T3 Connect" }} account that this environment trusts.`}
        >
          {connectDevices.map((device) => {
            const label = deviceLabel(device) ?? gt`Unknown device`;
            return (
              <AccessRow
                key={device.proofKeyThumbprint}
                label={label}
                detail={gt`Trusted · code ${{ code: device.verificationCode }}`}
                actions={
                  canWrite
                    ? [
                        {
                          id: "revoke",
                          title: gt`Revoke`,
                          image: "trash",
                          attributes: { destructive: true },
                        },
                      ]
                    : []
                }
                busy={pending === `device:${device.proofKeyThumbprint}`}
                onAction={() => requestRevokeConnectDevice(device, label)}
              />
            );
          })}
        </SettingsSection>
      ) : null}
    </>
  );
}

function AccessRow(props: {
  readonly label: string;
  readonly detail: string;
  readonly actions: MenuAction[];
  readonly scopes?: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly onAction: (id: string) => void;
}) {
  const gt = useGT();
  const scopes = props.scopes ?? [];
  const scopeCount = gt`${plural(
    { count: scopes.length },
    {
      one: part`${{ count: scopes.length }} scope`,
      other: part`${{ count: scopes.length }} scopes`,
    },
  )}`;
  const detail = props.scopes
    ? [props.detail, scopeCount].filter(Boolean).join(" · ")
    : props.detail;
  const actions: MenuAction[] = props.scopes
    ? [{ id: "scopes", title: gt`Granted scopes`, image: "info.circle" }, ...props.actions]
    : props.actions;
  return (
    <View className="min-h-16 flex-row items-center gap-3 px-4 py-3">
      <View className="min-w-0 shrink grow gap-0.5">
        <Text textRole="body" className="text-foreground" numberOfLines={1}>
          {props.label}
        </Text>
        {detail ? (
          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {actions.length > 0 ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`${{ client: props.label }} options`}
          title={props.label}
          actions={actions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "scopes") {
              Dialog.alert(gt`Granted scopes`, scopes.join("\n"));
            } else if (!props.busy) {
              props.onAction(nativeEvent.event);
            }
          }}
        >
          <ControlPill
            icon="ellipsis"
            accessibilityLabel={gt`${{ client: props.label }} options`}
            disabled={props.busy}
          />
        </Menu>
      ) : null}
    </View>
  );
}
