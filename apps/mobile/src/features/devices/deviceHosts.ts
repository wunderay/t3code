import {
  EasDeviceHostConfig,
  SshDeviceHostConfig,
  SimlockDeviceHostConfig,
  type DeviceHostConfig,
} from "@t3tools/contracts/device";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

const isSsh = Schema.is(SshDeviceHostConfig);
const isEas = Schema.is(EasDeviceHostConfig);
const isSimlock = Schema.is(SimlockDeviceHostConfig);

export function hostPatch(
  settings: Pick<ServerSettings, "deviceHosts" | "easDeviceHosts" | "simlockDeviceHosts">,
  host: DeviceHostConfig,
  remove: boolean,
): ServerSettingsPatch {
  const patch = <T extends DeviceHostConfig>(hosts: readonly T[], next: T) => {
    if (remove) return hosts.filter((item) => item.id !== next.id);
    return hosts.some((item) => item.id === next.id)
      ? hosts.map((item) => (item.id === next.id ? next : item))
      : [...hosts, next];
  };
  switch (host.kind) {
    case "ssh":
      return { deviceHosts: patch(settings.deviceHosts, host) };
    case "simlock":
      return { simlockDeviceHosts: patch(settings.simlockDeviceHosts, host) };
    case "eas":
      return { easDeviceHosts: patch(settings.easDeviceHosts, host) };
  }
}

export function deviceHostDraft(
  host: DeviceHostConfig,
  token: string | null,
  current: Pick<ServerSettings, "easDeviceHosts" | "simlockDeviceHosts">,
): DeviceHostConfig | null {
  if (host.kind === "ssh") return isSsh(host) ? host : null;
  if (host.kind === "eas") {
    const saved = current.easDeviceHosts.find((item) => item.id === host.id);
    const next = { ...host, accessToken: token?.trim() ?? saved?.accessToken ?? "" };
    return isEas(next) ? next : null;
  }
  const saved = current.simlockDeviceHosts.find(
    (item) => item.id === host.id && item.gatewayUrl === host.gatewayUrl,
  );
  const next = { ...host, agentToken: token?.trim() ?? saved?.agentToken ?? "" };
  return isSimlock(next) ? next : null;
}
