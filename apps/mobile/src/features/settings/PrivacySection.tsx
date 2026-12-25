import { useAtomValue } from "@effect/atom-react";
import type { PrivacyPreferences } from "@t3tools/contracts/settings";
import { privacyChanges } from "@t3tools/shared/privacy";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SettingsError, useEnvironmentSettingsWrite } from "./ProviderSettingsPage";
import { PRIVACY_KEYS, PRIVACY_OPTIONS } from "./privacy-settings";
import type { SettingsTarget } from "./settings-environment-filter";

/** What one environment may send to third parties; a save sends only the switches changed. */
export function PrivacySection(props: { readonly environment: SettingsTarget }) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, serverConfig } = props.environment;
  const saved = serverConfig.settings.privacy;
  const canEdit = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const [draft, setDraft] = useState<Partial<PrivacyPreferences>>({});
  const [message, setMessage] = useState<string | null>(null);
  const values = { ...saved, ...draft };
  const changes = privacyChanges(saved, draft);

  const save = async () => {
    if (!changes) return;
    setMessage(null);
    if (await write({ privacy: changes })) {
      setDraft({});
      setMessage(gt`Saved. Quit T3 Code on that computer and reopen it to apply.`);
    }
  };

  return (
    <SettingsSection
      title={gt`Privacy and data sharing`}
      footer={gt`Optional third-party requests are off by default. Model prompts, code context and coding-service requests still go to the providers you use. Saved changes apply after T3 Code on that computer is quit and reopened.`}
    >
      {!canEdit ? (
        <Text className="px-4 pt-3 text-foreground-muted">
          {gt`This connection lacks permission to change settings on ${{ environment: props.environment.label }}.`}
        </Text>
      ) : null}
      {PRIVACY_KEYS.map((key) => (
        <SettingsSwitchRow
          key={key}
          icon={PRIVACY_OPTIONS[key].icon}
          label={messages(PRIVACY_OPTIONS[key].label)}
          subtitle={messages(PRIVACY_OPTIONS[key].description)}
          value={values[key]}
          disabled={!canEdit || pending}
          onValueChange={(value) => {
            setMessage(null);
            setDraft((previous) => ({ ...previous, [key]: value }));
          }}
        />
      ))}
      <View className="border-t border-border-subtle">
        <ListActionRow
          icon="checkmark"
          label={pending ? gt`Saving…` : gt`Save privacy settings`}
          disabled={!changes || pending || !canEdit}
          onPress={() => void save()}
        />
      </View>
      {changes ? (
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
