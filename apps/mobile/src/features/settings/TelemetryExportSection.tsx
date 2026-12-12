import { useAtomValue } from "@effect/atom-react";
import type { OtlpSignal } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import {
  SettingsError,
  SettingsTextInput,
  useEnvironmentSettingsWrite,
} from "./ProviderSettingsPage";
import {
  OTLP_SIGNALS,
  initialOtlpChecks,
  isHttpUrl,
  otlpEndpointStatus,
  otlpRunningOverride,
  type OtlpEndpointCheck,
  type OtlpSignalDescriptor,
} from "./server-diagnostics";
import type { SettingsTarget } from "./settings-environment-filter";

type SignalKey = OtlpSignalDescriptor["key"];

const TONE_CLASS = {
  muted: "text-foreground-muted",
  pending: "text-warning-foreground",
  ok: "text-foreground",
  danger: "text-danger-foreground",
} as const;

/** OTLP export endpoints of one environment, each testable before it is saved. */
export function TelemetryExportSection(props: { readonly environment: SettingsTarget }) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, serverConfig } = props.environment;
  const saved = serverConfig.settings.observability;
  const running = serverConfig.observability;
  const canEdit = useAtomValue(serverEnvironment.checkOtlpEndpoint.permissionAtom(environmentId));
  const canCheck = canEdit && serverConfig.environment.capabilities.otlpEndpointCheck === true;
  const checkEndpoint = useAtomCommand(serverEnvironment.checkOtlpEndpoint, {
    reportFailure: false,
  });
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const [draft, setDraft] = useState<Partial<Record<SignalKey, string>>>({});
  const [checks, setChecks] = useState(() => initialOtlpChecks(saved, running));
  const [message, setMessage] = useState<string | null>(null);
  const values = { ...saved, ...draft };
  const changed = OTLP_SIGNALS.filter(({ key }) => values[key].trim() !== saved[key]);

  const sendCheck = async (key: SignalKey, signal: OtlpSignal, attempt: OtlpEndpointCheck) => {
    const { url } = attempt;
    const response = await checkEndpoint({ environmentId, input: { signal, url } });
    setChecks((previous) =>
      previous[key] !== attempt
        ? previous
        : {
            ...previous,
            [key]: { url, result: response._tag === "Success" ? response.value : "failed" },
          },
    );
  };

  const check = (key: SignalKey, signal: OtlpSignal, url: string) => {
    if (!isHttpUrl(url)) return;
    const attempt: OtlpEndpointCheck = { url, result: null };
    setChecks((previous) => ({ ...previous, [key]: attempt }));
    void sendCheck(key, signal, attempt);
  };

  const sendPendingChecks = useEffectEvent(() => {
    for (const { key, signal } of OTLP_SIGNALS) {
      const pendingCheck = checks[key];
      if (pendingCheck?.result === null) void sendCheck(key, signal, pendingCheck);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks the configured endpoints once the environment can run them, as web does
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- state changes only after the response arrives
    if (canCheck) sendPendingChecks();
  }, [canCheck]);

  const save = async () => {
    setMessage(null);
    const saved = await write({
      observability: Object.fromEntries(changed.map(({ key }) => [key, values[key].trim()])),
    });
    if (saved) {
      setDraft({});
      setMessage(gt`Saved. Restart the server to apply.`);
    }
  };

  return (
    <SettingsSection
      title={gt`OpenTelemetry export`}
      footer={gt`Send traces, metrics, and logs to an OTLP HTTP receiver. Restart the server to apply. Environment variables override these settings.`}
    >
      {!canEdit ? (
        <Text className="px-4 pt-3 text-foreground-muted">
          {gt`This connection lacks permission to change settings on ${{ environment: props.environment.label }}.`}
        </Text>
      ) : null}
      {OTLP_SIGNALS.map((descriptor, index) => {
        const { key, signal } = descriptor;
        const override = otlpRunningOverride(running, descriptor, messages);
        const url = override?.url ?? values[key].trim();
        const status = canCheck ? otlpEndpointStatus(url, checks[key], messages) : null;
        const statusLabel = override
          ? status
            ? `${override.label} · ${status.label}`
            : override.label
          : status?.label;
        return (
          <View
            key={key}
            className={`gap-2 px-4 py-3 ${index > 0 ? "border-t border-border-subtle" : ""}`}
          >
            <View className="flex-row items-center justify-between gap-3">
              <Text className="text-foreground">{messages(descriptor.label)}</Text>
              {statusLabel ? (
                <Text textRole="footnote" className={TONE_CLASS[status?.tone ?? "muted"]}>
                  {statusLabel}
                </Text>
              ) : null}
            </View>
            <View className="flex-row items-center gap-2">
              <View className="min-w-0 flex-1">
                <SettingsTextInput
                  accessibilityLabel={messages(descriptor.label)}
                  placeholder={`http://localhost:4318/v1/${signal}`}
                  keyboardType="url"
                  value={values[key]}
                  editable={canEdit && !pending}
                  onChangeText={(value) => {
                    setMessage(null);
                    setDraft((previous) => {
                      const next = { ...previous, [key]: value };
                      // A field edited back to the saved value is no longer a change to save.
                      if (value.trim() === saved[key]) delete next[key];
                      return next;
                    });
                  }}
                />
              </View>
              {canCheck ? (
                <ControlPill
                  variant="pill"
                  label={gt({ context: "button, tests an endpoint" })`Test`}
                  disabled={
                    !isHttpUrl(url) || (checks[key]?.url === url && checks[key].result === null)
                  }
                  onPress={() => check(key, signal, url)}
                />
              ) : null}
            </View>
            {override?.variable ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {running?.[key]
                  ? gt`Running: ${{ url: running[key] }} from ${{ variable: override.variable }}`
                  : gt`Running: Disabled from ${{ variable: override.variable }}`}
              </Text>
            ) : saved[key] !== (running?.[key] ?? "") ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {running?.[key] ? gt`Running: ${{ url: running[key] }}` : gt`Running: Disabled`}
              </Text>
            ) : null}
          </View>
        );
      })}
      <View className="border-t border-border-subtle">
        <ListActionRow
          icon="checkmark"
          label={pending ? gt`Saving…` : gt`Save`}
          disabled={changed.length === 0 || pending || !canEdit}
          onPress={() => void save()}
        />
      </View>
      {changed.length > 0 ? (
        <View className="border-t border-border-subtle">
          <ListActionRow
            icon="xmark"
            label={gt`Discard`}
            disabled={pending}
            onPress={() => {
              setDraft({});
              setMessage(null);
            }}
          />
        </View>
      ) : null}
      {message ? <Text className="px-4 pb-3 text-foreground-muted">{message}</Text> : null}
      <SettingsError message={error} />
    </SettingsSection>
  );
}
