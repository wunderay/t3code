import type { ThreadIsolationStatus } from "@t3tools/contracts/server";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";

/** Web's Off / On: isolation off, or on and refusing threads it cannot sandbox. */
export type IsolationMode = "off" | "on";

export const isolationMode = (enabled: boolean): IsolationMode => (enabled ? "on" : "off");

/** The settings a mode writes, or null when nothing changes. */
export function isolationModePatch(
  mode: IsolationMode,
  enabled: boolean,
): ServerSettingsPatch | null {
  const next = mode === "on";
  return next === enabled ? null : { threadIsolation: next };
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

/**
 * What a list's text holds: a folder or a `NAME=value` a line, whose value may hold spaces, and
 * names by line, space or comma.
 */
export const isolationEntries = (text: string, listKey: string) => [
  ...new Set(
    text
      .split(/\r?\n/)
      .flatMap((line) =>
        listKey.endsWith("Folders") || (listKey === "environment" && line.includes("="))
          ? [line.trim()]
          : line.split(/[\s,]+/),
      )
      .filter(Boolean),
  ),
];

export const isVariableEntry = (entry: string) => /^[A-Za-z_][A-Za-z0-9_]*(=.*)?$/.test(entry);
