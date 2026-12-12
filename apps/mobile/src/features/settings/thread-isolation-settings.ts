import type { ServerSettingsPatch, ThreadIsolationStatus } from "@t3tools/contracts";

/** Web's Off / Prefer / Require: isolation off, or on and refusing threads it cannot sandbox. */
export type IsolationMode = "off" | "prefer" | "require";

export const isolationMode = (enabled: boolean, refuseUnisolated: boolean): IsolationMode =>
  !enabled ? "off" : refuseUnisolated ? "require" : "prefer";

/** The settings a mode writes, touching only what it changes, or null when nothing changes. */
export function isolationModePatch(
  mode: IsolationMode,
  enabled: boolean,
  refuseUnisolated: boolean,
): ServerSettingsPatch | null {
  if (mode === "off") return enabled ? { threadIsolation: false } : null;
  const refuse = mode === "require";
  const policy =
    refuse === refuseUnisolated ? {} : { threadIsolationPolicy: { refuseUnisolated: refuse } };
  if (enabled) return refuse === refuseUnisolated ? null : policy;
  return { threadIsolation: true, ...policy };
}

/** Why each backend cannot run on the machine, as web's status line lists it. */
export function unavailableBackends(
  status: { readonly [K in "srt" | "docker"]: { readonly unavailable?: string } } | undefined,
): string[] {
  return (["srt", "docker"] as const).flatMap((backend) => {
    const reason = status?.[backend].unavailable;
    return reason === undefined ? [] : [`${backend === "srt" ? "srt" : "Docker"}: ${reason}.`];
  });
}

/** As on web: the status leads the section when something needs the owner, else sits with the runtime. */
export function isolationNeedsAttention(status: ThreadIsolationStatus): boolean {
  return (
    status.backend === null ||
    status.canSetUp === true ||
    status.canRemove === true ||
    Object.keys(status.threads ?? {}).length > 0 ||
    Object.keys(status[status.backend].notIsolated).length > 0
  );
}
