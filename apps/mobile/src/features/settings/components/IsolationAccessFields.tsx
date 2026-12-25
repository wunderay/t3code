import type { ThreadIsolationPolicy, ThreadIsolationOverride } from "@t3tools/contracts/settings";
import { VARIABLES_DESCRIPTION } from "@t3tools/client-runtime/threadIsolation";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { Button } from "../../../components/ui/Button";
import { AppText as Text } from "../../../components/ui/AppText";
import { isolationEntries, isVariableEntry } from "../thread-isolation-settings";
import { SettingField } from "./SettingField";
import { SettingsSection } from "./SettingsSection";

type ListKey =
  | "hosts"
  | "environment"
  | "gitCredentialHosts"
  | "readableFolders"
  | "writableFolders"
  | "keptFolders";

/** One list of the isolation policy or of a group: folders by line, names by line or space. */
export function IsolationListField(props: {
  readonly listKey: ListKey | "sharedPorts";
  readonly label: string;
  readonly description?: string | undefined;
  readonly entries: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onSave: (entries: ReadonlyArray<string>) => void;
}) {
  const m = useMessages();
  const { listKey } = props;
  const parse = (text: string) => isolationEntries(text, listKey);
  return (
    <SettingField
      label={props.label}
      disabled={props.disabled}
      description={props.description}
      value={props.entries.join("\n")}
      validate={
        listKey === "environment"
          ? (text) => (parse(text).every(isVariableEntry) ? null : m(VARIABLES_DESCRIPTION))
          : undefined
      }
      onSave={(text) => props.onSave(parse(text))}
    />
  );
}

export function IsolationAccessFields(props: {
  readonly policy: ThreadIsolationPolicy;
  readonly override?: ThreadIsolationOverride;
  readonly disabled: (key: ListKey) => boolean;
  readonly onChange: (patch: ThreadIsolationOverride) => void;
  readonly reset?: (key: ListKey) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const rules = { ...props.policy, ...props.override };
  const list = (key: ListKey, label: string, description?: string) => {
    const disabled = props.disabled(key);
    return (
      <View key={key}>
        <IsolationListField
          listKey={key}
          label={label}
          disabled={disabled}
          description={description}
          entries={rules[key]}
          onSave={(entries) => props.onChange({ [key]: entries })}
        />
        {props.reset && props.override?.[key] !== undefined ? (
          <Button
            label={gt`Use settings defaults`}
            disabled={disabled}
            tone="text"
            onPress={() => props.reset?.(key)}
          />
        ) : null}
      </View>
    );
  };
  return (
    <>
      {rules.network === "listed" ? (
        <SettingsSection>{list("hosts", gt`Allowed hosts`, "api.example.com:443")}</SettingsSection>
      ) : null}
      <SettingsSection title={gt`Shared folders`}>
        {list("readableFolders", gt`Read`, gt`One path per line`)}
        {list("writableFolders", gt`Write`, gt`One path per line`)}
        {props.override ? (
          props.policy.keptFolders.length ? (
            <Text className="p-4 text-sm text-foreground-muted">
              {gt`Always writable`}
              {"\n"}
              {props.policy.keptFolders.join("\n")}
            </Text>
          ) : null
        ) : (
          list(
            "keptFolders",
            gt`Keep access`,
            gt`Keep access lets every sandboxed thread write to that folder, even after this session ends.`,
          )
        )}
      </SettingsSection>
      <SettingsSection>
        {list("environment", gt`Environment variables`, m(VARIABLES_DESCRIPTION))}
        {list(
          "gitCredentialHosts",
          gt`Git sign-in`,
          gt`Threads can push to these hosts with this machine's Git sign-in, and can read that token.`,
        )}
      </SettingsSection>
    </>
  );
}
