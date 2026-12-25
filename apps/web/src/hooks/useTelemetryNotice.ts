import { useAtomValue } from "@effect/atom-react";
import { getPrivacyPreferences } from "@t3tools/shared/privacy";
import { msg, useGT, useMessages } from "gt-react";

import { primaryTelemetryLockAtom } from "~/lib/telemetryFleet";
import type { TelemetryHost } from "~/lib/telemetryFleet.logic";

/** Why a host keeps its level, in a few words. */
export function useTelemetryHostNote() {
  const gt = useGT();
  return (host: TelemetryHost): string | null => {
    switch (host.state) {
      case "locked":
        return host.status?.lockDetail === undefined
          ? gt`Locked`
          : gt`Locked by ${{ source: host.status.lockDetail }}`;
      case "read_only":
        return gt`Read-only`;
      case "offline":
        return gt`Offline`;
      case "unsupported":
        return gt`Older version`;
      case "editable":
        return host.status?.paused ? gt`Paused until its login shell answers` : null;
    }
  };
}

export const ANALYTICS_DISABLED = msg(
  "Product analytics is off on this device. Connected hosts follow their own privacy settings.",
);

/** A host lock or this device's privacy choice replaces the usual product analytics notice. */
export function useTelemetryLockedOffMessage(): string | undefined {
  const gt = useGT();
  const note = useTelemetryHostNote();
  const lock = useAtomValue(primaryTelemetryLockAtom);
  const m = useMessages();
  if (lock?.status.effectiveTier === "off")
    return `${gt`Telemetry is off on this computer.`} ${note(lock)}.`;
  return getPrivacyPreferences().productAnalytics ? undefined : m(ANALYTICS_DISABLED);
}
