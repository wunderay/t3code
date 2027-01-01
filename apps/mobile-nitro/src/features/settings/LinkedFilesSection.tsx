import { useAtomValue } from "@effect/atom-react";
import {
  canAddLinkedFile,
  LINKED_FILES_COPY,
  linkedFileFrom,
  linkedFileProblem,
  withLinkedFile,
} from "@t3tools/client-runtime/linked-files";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { LinkedFile } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, FieldRow, ToggleRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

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
  const m = useMessages();
  const { environmentId, serverConfig, label } = props.target;
  const files = serverConfig.settings.linkedFiles;
  const states = useAtomValue(serverEnvironment.linkedFileStates({ environmentId, input: {} }));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // A linked file opens to sandboxed threads and may leave the machine: providers authority too.
  const canWrite =
    useEnvironmentScope(environmentId, AuthProvidersManageScope) &&
    canWriteSettings &&
    !isManagedSettingPath(serverConfig.managedPolicy, "linkedFiles");
  const [editing, setEditing] = useState<{
    readonly file: LinkedFile | null;
    readonly draft: LinkedFile;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const save = async (previous: LinkedFile | null, next: LinkedFile | null) => {
    setPending(true);
    setError(undefined);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId,
        input: { patch: { linkedFiles: withLinkedFile(files, previous, next) } },
      },
      { reportFailure: false },
    );
    setPending(false);
    if (result._tag === "Success") {
      setEditing(null);
      return;
    }
    const cause = squashAtomCommandFailure(result);
    setError(cause instanceof Error ? cause.message : m(msg("Could not save settings")));
  };
  const title = m(LINKED_FILES_COPY.title);
  const sectionTitle = props.showLabel ? `${title} · ${label}` : title;
  if (editing !== null) {
    const { file, draft } = editing;
    const edit = (change: Partial<LinkedFile>) =>
      setEditing({ file, draft: { ...draft, ...change } });
    const next = linkedFileFrom(draft);
    const badPath =
      draft.path.trim() !== "" && linkedFileFrom({ ...draft, label: "label" }) === null;
    return (
      <GroupedSection
        title={sectionTitle}
        separated
        problem={error ?? (badPath ? m(LINKED_FILES_COPY.pathProblem) : undefined)}
      >
        <FieldRow
          key="label"
          label={m(msg("Name"))}
          defaultValue={draft.label}
          placeholder={m(msg("Team names"))}
          disabled={pending}
          onChange={(value) => edit({ label: value })}
        />
        <FieldRow
          key="path"
          label={m(msg("File path"))}
          defaultValue={draft.path}
          placeholder="/home/user/team/names.txt"
          verbatim
          disabled={pending}
          onChange={(path) => edit({ path })}
        />
        <ToggleRow
          key="share"
          title={m(LINKED_FILES_COPY.share)}
          description={m(LINKED_FILES_COPY.shareDescription)}
          value={draft.shareWithCloud}
          disabled={pending}
          onChange={(shareWithCloud) => edit({ shareWithCloud })}
        />
        <ActionRow
          key="save"
          icon="checkmark"
          title={m(msg("Save"))}
          busy={pending}
          disabled={!canWrite || next === null}
          onPress={() => {
            if (next !== null) void save(file, next);
          }}
        />
        {file === null ? null : (
          <ActionRow
            key="remove"
            icon="trash"
            title={m(msg("Remove"))}
            destructive
            disabled={!canWrite || pending}
            onPress={() => void save(file, null)}
          />
        )}
        <ActionRow
          key="cancel"
          icon="xmark"
          title={m(msg("Cancel"))}
          disabled={pending}
          onPress={() => {
            setError(undefined);
            setEditing(null);
          }}
        />
      </GroupedSection>
    );
  }
  return (
    <GroupedSection title={sectionTitle} footer={m(LINKED_FILES_COPY.description)} separated>
      {files.map((file) => {
        const problem = linkedFileProblem(file, states._tag === "Success" ? states.value : null);
        return (
          <GroupedRow
            key={file.path}
            icon="doc.text"
            title={file.label}
            subtitle={[
              file.path,
              file.shareWithCloud ? m(msg("Shared with cloud threads")) : null,
              problem === undefined ? null : m(problem),
            ]
              .filter((line) => line !== null)
              .join("\n")}
            subtitleLines={0}
            disabled={!canWrite}
            onPress={() => setEditing({ file, draft: file })}
          />
        );
      })}
      <ActionRow
        key="add"
        icon="plus"
        title={m(LINKED_FILES_COPY.add)}
        disabled={!canWrite || !canAddLinkedFile(files)}
        onPress={() => setEditing({ file: null, draft: NEW_FILE })}
      />
    </GroupedSection>
  );
}
