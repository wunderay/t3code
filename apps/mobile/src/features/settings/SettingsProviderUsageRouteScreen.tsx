import type { StaticScreenProps } from "@react-navigation/native";
import { sourceIdFromUrl } from "@t3tools/client-runtime/usage-limit-sources";
import {
  isManagedSettingPath,
  type EnvironmentId,
  type UsageLimitSourceId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { SettingsSection } from "./components/SettingsSection";
import {
  ProviderSettingsPage,
  SettingsError,
  SettingsTextInput,
  useEnvironmentSettingsWrite,
  useProviderEnvironment,
} from "./ProviderSettingsPage";

const CLI_PROXY_NAME = "CLI Proxy";

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function SettingsProviderUsageRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  const { environmentId } = route.params;
  const { environment, canManage } = useProviderEnvironment(environmentId);
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const [adding, setAdding] = useState<"cliproxy" | "http" | null>(null);
  if (!environment) return <ProviderSettingsPage title={gt`Usage sources`} connected={false} />;
  const sources = environment.serverConfig.settings.usageLimitSources;
  const policy = environment.serverConfig.managedPolicy;
  const locked = isManagedSettingPath(policy, "usageLimitSources");
  const disabled = !canManage || pending || locked;
  const remove = (id: UsageLimitSourceId, label: string) =>
    Dialog.alert(
      gt`Remove ${{ name: label }}?`,
      gt`The saved connection and its credentials are removed from this environment.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () => void write({ usageLimitSources: { [id]: null } }),
        },
      ],
    );
  return (
    <ProviderSettingsPage title={gt`Usage sources`} connected>
      <SettingsSection
        title={environment.label}
        footer={
          locked
            ? gt`Managed by ${{ organization: policy?.organization }}.`
            : gt`The Usage tab shows the quotas these sources report beside each provider.`
        }
      >
        {Object.entries(sources).map(([id, source]) => {
          const label = source.label?.trim() || source.url;
          const kind = source.kind === "http" ? gt`HTTP quota source` : CLI_PROXY_NAME;
          return (
            <ListRowLayout
              key={id}
              label={label}
              description={label === source.url ? kind : `${kind} · ${source.url}`}
              accessory={
                <View className="flex-row items-center gap-2">
                  <ControlPill
                    variant="pill"
                    label={gt`Remove`}
                    accessibilityLabel={gt`Remove ${{ name: label }}`}
                    disabled={disabled}
                    onPress={() => remove(id as UsageLimitSourceId, label)}
                  />
                  <ThemedSwitch
                    accessibilityLabel={gt`Use ${{ name: label }}`}
                    disabled={disabled}
                    value={source.enabled}
                    onValueChange={(enabled) =>
                      void write({ usageLimitSources: { [id]: { ...source, enabled } } })
                    }
                  />
                </View>
              }
            />
          );
        })}
        {adding ? (
          <AddUsageSource
            kind={adding}
            disabled={disabled}
            onCancel={() => setAdding(null)}
            onSave={(url, label, key) => {
              const id = sourceIdFromUrl(url, sources, adding);
              void write({
                usageLimitSources: {
                  [id]: {
                    kind: adding,
                    ...(label ? { label } : {}),
                    url,
                    managementKey: key,
                    enabled: true,
                  },
                },
              }).then((saved) => {
                if (saved) setAdding(null);
              });
            }}
          />
        ) : (
          <>
            <ListActionRow
              icon="plus"
              label={gt`Add hub`}
              description={gt`A CLIProxyAPI hub's pooled Codex, Claude, and Grok accounts.`}
              disabled={disabled}
              onPress={() => setAdding("cliproxy")}
            />
            <ListActionRow
              icon="plus"
              label={gt`Add HTTP source`}
              description={gt`An endpoint that reports quotas.`}
              disabled={disabled}
              onPress={() => setAdding("http")}
            />
          </>
        )}
        <SettingsError message={error} />
      </SettingsSection>
    </ProviderSettingsPage>
  );
}

function AddUsageSource(props: {
  readonly kind: "cliproxy" | "http";
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onSave: (url: string, label: string, key: string) => void;
}) {
  const gt = useGT();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [key, setKey] = useState("");
  const http = props.kind === "http";
  const endpoint = parseUrl(url.trim());
  const valid = http
    ? endpoint !== null &&
      /^https?:$/.test(endpoint.protocol) &&
      !endpoint.username &&
      !endpoint.password
    : url.trim().length > 0 && key.trim().length > 0;
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <SettingsTextInput
        accessibilityLabel={http ? gt`Endpoint URL` : gt`Hub URL`}
        placeholder="https://hub.example.ts.net:8318"
        keyboardType="url"
        editable={!props.disabled}
        value={url}
        onChangeText={setUrl}
      />
      <SettingsTextInput
        accessibilityLabel={http ? gt`Bearer token (optional)` : gt`Management key`}
        placeholder={http ? gt`Bearer token (optional)` : gt`Management key`}
        secureTextEntry
        editable={!props.disabled}
        value={key}
        onChangeText={setKey}
      />
      <SettingsTextInput
        accessibilityLabel={gt`Name (optional)`}
        placeholder={gt`Name (optional)`}
        autoCapitalize="sentences"
        editable={!props.disabled}
        value={label}
        onChangeText={setLabel}
      />
      <View className="flex-row justify-end gap-2">
        <ControlPill variant="pill" label={gt`Cancel`} onPress={props.onCancel} />
        <ControlPill
          variant="primary"
          label={gt`Add`}
          disabled={props.disabled || !valid}
          onPress={() => props.onSave(url.trim(), label.trim(), key.trim())}
        />
      </View>
    </View>
  );
}
