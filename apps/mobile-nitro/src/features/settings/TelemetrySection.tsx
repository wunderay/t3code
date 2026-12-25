import { useAtomValue } from "@effect/atom-react";
import { createHostTelemetry, telemetryOptions } from "@t3tools/client-runtime/telemetry";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TelemetryTier } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { confirm } from "../../ui/uikit.ts";
import { ChoiceRow } from "./controls.tsx";

const telemetry = createHostTelemetry({
  presentationAtom: environmentPresentations.presentationAtom,
  projectionAtom: (environmentId) =>
    serverEnvironment.configProjection({ environmentId, input: {} }),
  command: serverEnvironment.setTelemetryTier,
});

export function TelemetrySection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const host = useAtomValue(telemetry.hostAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!host) return null;
  const { footer, rows } = telemetryOptions(host, m);
  const choose = async (tier: TelemetryTier) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const outcome = await telemetry
      .choose(appAtomRegistry, host, tier, confirm, m)
      .catch(() => "failed");
    setFailed(outcome === "failed");
    setBusy(false);
  };
  return (
    <GroupedSection
      separated
      title={m(msg("Telemetry level"))}
      {...(footer === undefined ? {} : { footer })}
      problem={failed ? m(msg("The action could not be completed. Try again.")) : undefined}
    >
      {rows.map((row) => (
        <ChoiceRow
          key={row.tier}
          title={row.label}
          description={row.description}
          selected={row.selected}
          disabled={busy || row.disabled}
          onPress={() => void choose(row.tier)}
        />
      ))}
    </GroupedSection>
  );
}
