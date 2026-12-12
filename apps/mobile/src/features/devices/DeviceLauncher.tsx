import { useAtomValue } from "@effect/atom-react";
import {
  type DeviceConfigureInput,
  type DeviceHostConfig,
  type DeviceServiceState,
  type DeviceSummary,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { useHardwareBack } from "../../lib/backHandler";
import { deviceEnvironment } from "../../state/device";
import { useEnvironmentServerConfig } from "../../state/entities";
import { type EnvironmentQueryView } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { PreviewControls, previewSucceeded } from "../browser/PreviewControls";
import { DeviceHostEditor } from "./DeviceHostEditor";
import { threadDevicePreviews } from "./threadDevicePreviews";

export function DeviceLauncher({
  environmentId,
  threadId,
  state,
  onClose,
  onSelect,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  state: EnvironmentQueryView<DeviceServiceState>;
  onClose: () => void;
  onSelect: (key: string) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentServerConfig(environmentId)?.settings;
  const configure = useAtomCommand(deviceEnvironment.configure, { reportFailure: false });
  const list = useAtomCommand(deviceEnvironment.list, { reportFailure: false });
  const open = useAtomCommand(deviceEnvironment.open, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const canConfigure = useAtomValue(deviceEnvironment.configure.permissionAtom(environmentId));
  const canOpen = useAtomValue(deviceEnvironment.open.permissionAtom(environmentId));
  const [editing, setEditing] = useState<DeviceHostConfig | DeviceHostConfig["kind"] | null>(null);
  const [busy, setBusy] = useState(false);
  const data = state.data;
  const enabled = data !== null && data.hostStatus !== "disabled";
  const previews = threadDevicePreviews(data, threadId);
  useHardwareBack(editing !== null, () => {
    setEditing(null);
    return true;
  });
  const probe = useEffectEvent((signal: AbortSignal) => {
    if (data?.hostStatus === "idle") void list({ environmentId, input: {} }, { signal });
  });
  const loaded = data !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an idle hub has no discovered devices after the server restarts
  useEffect(() => {
    if (!loaded) return;
    const controller = new AbortController();
    probe(controller.signal);
    return () => controller.abort();
  }, [loaded]);
  const change = async (input: DeviceConfigureInput) => {
    setBusy(true);
    const result = await configure({ environmentId, input }).finally(() => setBusy(false));
    previewSucceeded(result);
  };
  const launch = async (device: DeviceSummary) => {
    setBusy(true);
    const result = await open({
      environmentId,
      input: { threadId, hostId: device.hostId, deviceId: device.id, platform: device.platform },
    }).finally(() => setBusy(false));
    if (previewSucceeded(result))
      onSelect(JSON.stringify([result.value.hostId, result.value.deviceId]));
  };
  if (editing && settings && canConfigure)
    return (
      <DeviceHostEditor
        environmentId={environmentId}
        settings={settings}
        editing={editing}
        onClose={() => setEditing(null)}
      />
    );
  return (
    <PreviewControls title={gt({ context: "screen title" })`Devices`} onClose={onClose}>
      {state.error ? (
        <ListActionRow label={gt`Retry`} description={state.error} onPress={state.refresh} />
      ) : null}
      {!data && !state.error ? <AppActivityIndicator /> : null}
      {data ? (
        <ListSection footer={data.hostStatusDetail}>
          <ListToggleRow
            label={gt`Use devices`}
            description={gt`Enable this environment to open simulators and emulators, whether they run here or on a remote device host.`}
            value={enabled}
            disabled={!canConfigure || busy}
            onValueChange={(value) =>
              void change(
                value
                  ? { enabled: true, onboardingCompleted: true }
                  : { enabled: false, agentAccessEnabled: false },
              )
            }
          />
          {enabled ? (
            <ListToggleRow
              label={gt`Agents can use devices`}
              description={gt`Allow new agent sessions in this environment to start and control local and remote devices, with required tools set up automatically.`}
              disabled={!canConfigure || busy}
              value={data.agentAccessEnabled}
              onValueChange={(agentAccessEnabled) => void change({ agentAccessEnabled })}
            />
          ) : null}
          {enabled ? (
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Refresh devices`}
              loading={busy}
              onPress={() => {
                setBusy(true);
                void list({ environmentId, input: {} })
                  .then(previewSucceeded)
                  .finally(() => setBusy(false));
              }}
            />
          ) : null}
        </ListSection>
      ) : null}
      {previews.length ? (
        <ListSection title={gt`View device`}>
          {previews.map((preview) => (
            <ListActionRow
              key={preview.key}
              label={preview.name}
              description={preview.description}
              disabled={busy}
              onPress={() => onSelect(preview.key)}
            />
          ))}
        </ListSection>
      ) : null}
      {enabled &&
        data?.hosts.map((host) => {
          const status = data.hostStatuses[host.id];
          const devices = data.devices.filter(
            (device) =>
              device.hostId === host.id &&
              !previews.some(
                (preview) =>
                  preview.session.hostId === host.id && preview.session.deviceId === device.id,
              ),
          );
          const notes = [
            status?.detail,
            ...host.platforms
              .filter((platform) => !platform.available)
              .map((platform) => platform.reason),
          ]
            .filter(Boolean)
            .join("\n");
          return (
            <ListSection key={host.id} title={host.label} footer={notes}>
              {devices.map((device) => (
                <ListActionRow
                  key={device.id}
                  label={device.name}
                  description={[
                    device.platform,
                    device.version,
                    device.physical ? gt`Physical` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  disabled={!canOpen || busy}
                  loading={data.bootingDevices?.some(
                    (item) =>
                      item.threadId === threadId &&
                      item.hostId === host.id &&
                      item.id === device.id,
                  )}
                  detail={device.booted ? gt`Open` : gt`Start`}
                  onPress={() => {
                    if (host.kind === "eas" && !device.booted)
                      Dialog.confirm({
                        title: device.name,
                        message: gt`Sessions bill the project's Expo account. "From the thread's project" reads extra.eas.projectId from the project's app config.`,
                        confirmText: gt`Start`,
                        onConfirm: () => void launch(device),
                      });
                    else void launch(device);
                  }}
                />
              ))}
              {data.supportsHostRetry && status?.status === "failed" ? (
                <ListActionRow
                  label={gt`Retry`}
                  disabled={busy}
                  onPress={() =>
                    void list({ environmentId, input: { retryHostId: host.id } }).then(
                      previewSucceeded,
                    )
                  }
                />
              ) : null}
            </ListSection>
          );
        })}
      {settings && data && canConfigure ? (
        <ListSection title={gt`Add source`}>
          {[
            ...settings.deviceHosts,
            ...settings.easDeviceHosts,
            ...settings.simlockDeviceHosts,
          ].map((host) => (
            <ListActionRow
              key={host.id}
              label={host.label}
              detail={gt`Edit device host`}
              disabled={busy}
              onPress={() => setEditing(host)}
            />
          ))}
          <ListActionRow
            label={gt`Machine over SSH`}
            icon="plus"
            disabled={busy}
            onPress={() => setEditing("ssh")}
          />
          {data.supportsEasHosts ? (
            <ListActionRow
              label={gt`Expo Simulators`}
              icon="plus"
              disabled={busy}
              onPress={() => setEditing("eas")}
            />
          ) : null}
          {data.supportsSimlockHosts ? (
            <>
              <ListToggleRow
                label={gt`Simlock device hosts`}
                value={settings.simlockDeviceHostsEnabled}
                disabled={busy}
                onValueChange={(simlockDeviceHostsEnabled) => {
                  setBusy(true);
                  void update({ environmentId, input: { patch: { simlockDeviceHostsEnabled } } })
                    .then(previewSucceeded)
                    .finally(() => setBusy(false));
                }}
              />
              {settings.simlockDeviceHostsEnabled ? (
                <ListActionRow
                  label={gt`Simlock pool (alpha)`}
                  icon="plus"
                  disabled={busy}
                  onPress={() => setEditing("simlock")}
                />
              ) : null}
            </>
          ) : null}
        </ListSection>
      ) : null}
    </PreviewControls>
  );
}
