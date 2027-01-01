import {
  canAddLinkedFile,
  LINKED_FILES_COPY,
  linkedFileFrom,
  linkedFileProblem,
  withLinkedFile,
} from "@t3tools/client-runtime/linked-files";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { LinkedFile } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { SettingsError, useEnvironmentSettingsWrite } from "../ProviderSettingsPage";
import type { SettingsTarget } from "../settings-environment-filter";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

const NEW_FILE: LinkedFile = { label: "", path: "", shareWithCloud: false };

/** Files agents look names and terms up in, of one environment. Older servers drop the list. */
export function LinkedFilesSection(props: {
  readonly target: SettingsTarget;
  /** Names the environment when several are shown. */
  readonly showLabel: boolean;
}) {
  return props.target.serverConfig.environment.capabilities.linkedFiles ? (
    <LinkedFilesList {...props} />
  ) : null;
}

function LinkedFilesList(props: { readonly target: SettingsTarget; readonly showLabel: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, serverConfig, label } = props.target;
  const files = serverConfig.settings.linkedFiles;
  const states = useEnvironmentQuery(
    serverEnvironment.linkedFileStates({ environmentId, input: {} }),
  );
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // A linked file opens to sandboxed threads and may leave the machine: providers authority too.
  const canWrite =
    useEnvironmentScope(environmentId, AuthProvidersManageScope) &&
    canWriteSettings &&
    !isManagedSettingPath(serverConfig.managedPolicy, "linkedFiles");
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const [editing, setEditing] = useState<{ readonly file: LinkedFile | null } | null>(null);
  const save = async (previous: LinkedFile | null, next: LinkedFile | null) => {
    if (await write({ linkedFiles: withLinkedFile(files, previous, next) })) setEditing(null);
  };
  const form = (file: LinkedFile | null) => (
    <LinkedFileForm
      key={file?.path ?? ""}
      file={file}
      disabled={pending || !canWrite}
      onSave={(next) => void save(file, next)}
      onRemove={file === null ? undefined : () => void save(file, null)}
      onCancel={() => setEditing(null)}
    />
  );
  const title = m(LINKED_FILES_COPY.title);
  return (
    <SettingsSection
      title={props.showLabel ? `${title} · ${label}` : title}
      footer={m(LINKED_FILES_COPY.description)}
    >
      {files.map((file) => {
        if (editing?.file?.path === file.path) return form(file);
        const problem = linkedFileProblem(file, states.data);
        return (
          <ListActionRow
            key={file.path}
            icon="doc.text"
            label={file.label}
            description={
              file.shareWithCloud ? `${file.path}\n${gt`Shared with cloud threads`}` : file.path
            }
            problem={problem === undefined ? undefined : m(problem)}
            disabled={!canWrite || editing !== null}
            onPress={() => setEditing({ file })}
          />
        );
      })}
      {editing?.file === null ? (
        form(null)
      ) : (
        <ListActionRow
          icon="plus"
          label={m(LINKED_FILES_COPY.add)}
          disabled={!canWrite || editing !== null || !canAddLinkedFile(files)}
          onPress={() => setEditing({ file: null })}
        />
      )}
      <SettingsError message={error} />
    </SettingsSection>
  );
}

function LinkedFileForm(props: {
  readonly file: LinkedFile | null;
  readonly disabled: boolean;
  readonly onSave: (file: LinkedFile) => void;
  readonly onRemove: (() => void) | undefined;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState(props.file ?? NEW_FILE);
  const next = linkedFileFrom(draft);
  const badPath = draft.path.trim() !== "" && linkedFileFrom({ ...draft, label: "label" }) === null;
  return (
    <View className="pb-3">
      <View className="gap-2 px-4 py-3">
        <Text className="text-base text-foreground">{gt`Name`}</Text>
        <AppTextInput
          accessibilityLabel={gt`Name`}
          value={draft.label}
          maxLength={64}
          placeholder={gt`Team names`}
          onChangeText={(label) => setDraft({ ...draft, label })}
          className="rounded-xl bg-background px-3 py-2 text-base text-foreground"
        />
        <Text className="text-base text-foreground">{gt`File path`}</Text>
        <AppTextInput
          accessibilityLabel={gt`File path`}
          value={draft.path}
          placeholder="/home/user/team/names.txt"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(path) => setDraft({ ...draft, path })}
          className="rounded-xl bg-background px-3 py-2 text-base text-foreground"
        />
        {badPath ? (
          <Text className="text-sm text-danger-foreground">{m(LINKED_FILES_COPY.pathProblem)}</Text>
        ) : null}
      </View>
      <SettingsSwitchRow
        icon="cloud"
        label={m(LINKED_FILES_COPY.share)}
        subtitle={m(LINKED_FILES_COPY.shareDescription)}
        value={draft.shareWithCloud}
        disabled={props.disabled}
        onValueChange={(shareWithCloud) => setDraft({ ...draft, shareWithCloud })}
      />
      <View className="flex-row flex-wrap gap-2 px-4 pt-2">
        <Button
          tone="primary"
          label={gt`Save`}
          disabled={props.disabled || next === null}
          onPress={() => next !== null && props.onSave(next)}
        />
        <Button tone="secondary" label={gt`Cancel`} onPress={props.onCancel} />
        {props.onRemove === undefined ? null : (
          <Button
            tone="danger"
            label={gt`Remove`}
            disabled={props.disabled}
            onPress={props.onRemove}
          />
        )}
      </View>
    </View>
  );
}
