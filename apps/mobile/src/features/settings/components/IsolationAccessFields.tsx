import { type ThreadIsolationPolicy, type ThreadIsolationOverride } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { Button } from "../../../components/ui/Button";
import { AppText as Text } from "../../../components/ui/AppText";
import { SettingField } from "./SettingField";
import { SettingsSection } from "./SettingsSection";

type ListKey =
  | "hosts"
  | "environment"
  | "gitCredentialHosts"
  | "readableFolders"
  | "writableFolders"
  | "keptFolders";
export function IsolationAccessFields(props: {
  readonly policy: ThreadIsolationPolicy;
  readonly override?: ThreadIsolationOverride;
  readonly disabled: (key: ListKey) => boolean;
  readonly onChange: (patch: ThreadIsolationOverride) => void;
  readonly reset?: (key: ListKey) => void;
}) {
  const gt = useGT();
  const rules = { ...props.policy, ...props.override };
  const list = (key: ListKey, label: string, description?: string) => {
    const names = key === "hosts" || key === "environment" || key === "gitCredentialHosts";
    const disabled = props.disabled(key);
    return (
      <View key={key}>
        <SettingField
          label={label}
          disabled={disabled}
          description={description}
          value={rules[key].join("\n")}
          validate={
            key === "environment"
              ? (text) =>
                  text
                    .split(/[\s,]+/)
                    .every((name) => !name || /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
                    ? null
                    : gt`Enter variable names only. Values come from the server.`
              : undefined
          }
          onSave={(text) =>
            props.onChange({
              [key]: [
                ...new Set(
                  text
                    .split(names ? /[\s,]+/ : /\r?\n/)
                    .map((item) => item.trim())
                    .filter(Boolean),
                ),
              ],
            })
          }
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
        {list(
          "environment",
          gt`Environment variables`,
          gt`Enter variable names only. Values come from the server.`,
        )}
        {list(
          "gitCredentialHosts",
          gt`Git sign-in`,
          gt`Threads can push to these hosts with this machine's Git sign-in, and can read that token.`,
        )}
      </SettingsSection>
    </>
  );
}
