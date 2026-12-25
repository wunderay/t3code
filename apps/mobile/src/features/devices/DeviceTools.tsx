import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DeviceActionInput, DeviceDetail, DevicePermission } from "@t3tools/contracts/device";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { DeviceChoice } from "./DeviceChoice";
import { deviceEnvironment } from "../../state/device";
import { useAtomCommand } from "../../state/use-atom-command";
import { PreviewControls, PreviewField, previewSucceeded } from "../browser/PreviewControls";
import { type ThreadDevicePreview } from "./threadDevicePreviews";

type Action<T = DeviceActionInput> = T extends DeviceActionInput
  ? Omit<T, "hostId" | "deviceId">
  : never;

export function DeviceTools({
  environmentId,
  preview,
  onClose,
}: {
  environmentId: EnvironmentId;
  preview: ThreadDevicePreview;
  onClose: () => void;
}) {
  const gt = useGT();
  const { hostId, deviceId, platform } = preview.session;
  const ios = platform === "ios";
  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const [busy, setBusy] = useState(true);
  const [url, setUrl] = useState("");
  const [app, setApp] = useState<string | null>(null);
  const [push, setPush] = useState("");
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [permission, setPermission] = useState<DevicePermission>("camera");
  const read = useAtomCommand(deviceEnvironment.detail, { reportFailure: false });
  const action = useAtomCommand(deviceEnvironment.action, { reportFailure: false });
  const canOperate = useAtomValue(deviceEnvironment.action.permissionAtom(environmentId));
  const disabled = busy || !canOperate;
  const settings = detail?.settings;
  const foreground = detail?.foregroundApp?.id;
  const appId = app?.trim() ?? foreground ?? "";
  const request = async (edit?: Action) => {
    setBusy(true);
    const target = { hostId, deviceId };
    const result = await (edit
      ? action({ environmentId, input: { ...target, ...edit } })
      : read({ environmentId, input: target }));
    setBusy(false);
    if (previewSucceeded(result)) setDetail(result.value);
  };
  const readInitial = useEffectEvent((signal: AbortSignal) =>
    read({ environmentId, input: { hostId, deviceId } }, { signal }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the attached device's current settings on opening its tools
  useEffect(() => {
    const controller = new AbortController();
    void readInitial(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setBusy(false);
      if (previewSucceeded(result)) setDetail(result.value);
    });
    return () => controller.abort();
  }, []);
  const permissions: Array<[DevicePermission, string]> = [
    ["camera", gt`Camera`],
    ["microphone", gt`Microphone`],
    ["photos", gt`Photos`],
    ["contacts", gt`Contacts`],
    ["calendar", gt`Calendar`],
    ["location", gt`Location`],
    ["notifications", gt`Notifications`],
    ["motion", ios ? gt`Motion` : gt`Physical activity`],
  ];
  if (ios)
    permissions.push(
      ["reminders", gt`Reminders`],
      ["media-library", gt`Media library`],
      ["faceid", "Face ID"],
    );
  const toggles: Array<[Extract<Action, { type: "setToggle" }>["setting"], string]> = [
    ["reduceMotion", gt`Reduce Motion`],
  ];
  if (ios)
    toggles.push(
      ["increaseContrast", gt`Increase Contrast`],
      ["reduceTransparency", gt`Reduce Transparency`],
      ["showBorders", gt`Show Borders`],
      ["voiceOver", "VoiceOver"],
    );
  else toggles.push(["networkEnabled", gt`Network`]);
  return (
    <PreviewControls title={preview.name} onClose={onClose}>
      <ListSection title={gt`Device tools`}>
        <ListActionRow
          label={gt`Foreground`}
          description={foreground ?? gt`Unknown`}
          loading={busy}
          icon="arrow.clockwise"
          onPress={() => void request()}
        />
        <View className="gap-3 p-4">
          <PreviewField label={gt`App ID`} value={app ?? foreground ?? ""} onChangeText={setApp} />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Launch`}
              disabled={disabled || !appId}
              onPress={() => void request({ type: "launchApp", appId })}
            />
            <Button
              label={gt`Terminate`}
              disabled={disabled || !appId}
              onPress={() => void request({ type: "terminateApp", appId })}
            />
          </View>
          <PreviewField label={gt`https://… or myapp://`} value={url} onChangeText={setUrl} />
          <Button
            label={gt`Open`}
            disabled={disabled || !url.trim()}
            onPress={() => void request({ type: "openUrl", url: url.trim() })}
          />
          {ios ? (
            <>
              <PreviewField label={gt`Push notification`} value={push} onChangeText={setPush} />
              <Button
                label={gt`Send`}
                disabled={disabled || !push.trim() || !appId}
                onPress={() => void request({ type: "sendPush", appId, payload: push })}
              />
            </>
          ) : null}
        </View>
        <DeviceChoice
          label={gt`Permission`}
          options={permissions}
          selected={permission}
          onSelect={setPermission}
          disabled={disabled}
        />
        <View className="flex-row flex-wrap gap-2 p-4">
          {(["grant", "revoke", "reset"] as const).map((decision) =>
            decision === "reset" && !ios ? null : (
              <Button
                size="compact"
                key={decision}
                label={
                  decision === "grant" ? gt`Grant` : decision === "revoke" ? gt`Revoke` : gt`Reset`
                }
                disabled={disabled || !appId}
                onPress={() => void request({ type: "setPermission", appId, permission, decision })}
              />
            ),
          )}
        </View>
      </ListSection>
      <ListSection title={gt`Appearance`}>
        <DeviceChoice
          label={gt`Appearance`}
          disabled={disabled}
          options={
            [
              ["light", gt`Light`],
              ["dark", gt`Dark`],
            ] as const
          }
          selected={settings?.appearance}
          onSelect={(value) => void request({ type: "setAppearance", value })}
        />
        <DeviceChoice
          label={gt`Text size`}
          disabled={disabled}
          options={
            [
              ["small", gt`Small`],
              ["default", gt`Default`],
              ["large", gt`Large`],
              ["extra-large", gt`Extra large`],
            ] as const
          }
          selected={settings?.textSize}
          onSelect={(value) => void request({ type: "setTextSize", value })}
        />
        {ios ? (
          <>
            <DeviceChoice
              label="Liquid Glass"
              disabled={disabled || !settings?.liquidGlass}
              options={
                [
                  ["clear", gt`Clear`],
                  ["tinted", gt`Tinted`],
                ] as const
              }
              selected={settings?.liquidGlass}
              onSelect={(value) => void request({ type: "setLiquidGlass", value })}
            />
            <DeviceChoice
              label={gt`Color filter`}
              disabled={disabled}
              options={
                [
                  ["none", gt`None`],
                  ["grayscale", gt`Grayscale`],
                  ["red-green", gt`Red / green (protanopia)`],
                  ["green-red", gt`Green / red (deuteranopia)`],
                  ["blue-yellow", gt`Blue / yellow (tritanopia)`],
                ] as const
              }
              selected={settings?.colorFilter}
              onSelect={(value) => void request({ type: "setColorFilter", value })}
            />
          </>
        ) : (
          <DeviceChoice
            label={gt`Orientation`}
            disabled={disabled}
            options={
              [
                ["portrait", gt`Portrait`],
                ["landscape_left", gt`Landscape left`],
                ["portrait_upside_down", gt`Upside down`],
                ["landscape_right", gt`Landscape right`],
              ] as const
            }
            selected={undefined}
            onSelect={(value) => void request({ type: "setOrientation", value })}
          />
        )}
        {toggles.map(([setting, label]) => (
          <ListToggleRow
            key={setting}
            label={label}
            disabled={disabled}
            value={settings?.[setting] ?? null}
            onValueChange={(value) => void request({ type: "setToggle", setting, value })}
          />
        ))}
        <ListActionRow
          label={gt`Shake`}
          disabled={disabled}
          onPress={() => void request({ type: "shake" })}
        />
      </ListSection>
      <ListSection title={gt`Location`}>
        <View className="p-4 gap-3">
          <PreviewField
            label={gt`Latitude`}
            value={lat}
            placeholder={settings?.location?.latitude.toString()}
            onChangeText={setLat}
          />
          <PreviewField
            label={gt`Longitude`}
            value={lon}
            placeholder={settings?.location?.longitude.toString()}
            onChangeText={setLon}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Set`}
              disabled={
                disabled ||
                !lat.trim() ||
                !lon.trim() ||
                !(Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180)
              }
              onPress={() =>
                void request({ type: "setLocation", latitude: Number(lat), longitude: Number(lon) })
              }
            />
            {ios ? (
              <Button
                label={gt`Clear`}
                disabled={disabled}
                onPress={() => void request({ type: "clearLocation" })}
              />
            ) : null}
          </View>
        </View>
      </ListSection>
    </PreviewControls>
  );
}
