import { useAtomValue } from "@effect/atom-react";
import {
  createHostTelemetry,
  telemetryOptions,
  type TelemetryReview,
} from "@t3tools/client-runtime/telemetry";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TelemetryTier } from "@t3tools/contracts/settings";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";

const telemetry = createHostTelemetry({
  presentationAtom: environmentPresentations.presentationAtom,
  projectionAtom: (environmentId) =>
    serverEnvironment.configProjection({ environmentId, input: {} }),
  command: serverEnvironment.setTelemetryTier,
});

function confirm(review: TelemetryReview) {
  return new Promise<boolean>((resolve) => {
    void Dialog.confirm({
      ...review,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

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
    <SettingsSection
      separated
      title={m(msg("Telemetry level"))}
      {...(footer === undefined ? {} : { footer })}
      problem={failed ? m(msg("The action could not be completed. Try again.")) : undefined}
    >
      {rows.map((row) => (
        <ListChoiceRow
          key={row.tier}
          label={row.label}
          description={row.description}
          selected={row.selected}
          disabled={busy || row.disabled}
          onPress={() => void choose(row.tier)}
        />
      ))}
    </SettingsSection>
  );
}
