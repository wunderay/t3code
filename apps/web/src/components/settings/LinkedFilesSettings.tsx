import {
  canAddLinkedFile,
  LINKED_FILES_COPY,
  linkedFileFrom,
  linkedFileProblem,
  withLinkedFile,
} from "@t3tools/client-runtime/linked-files";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { LinkedFile } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { FileTextIcon, PlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { FieldProblem, useSaveEnvironmentSettings } from "./SettingsItemRow";
import { SettingsSearchTarget, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const NEW_FILE: LinkedFile = { label: "", path: "", shareWithCloud: false };

/** Files agents look names and terms up in. An older server would drop the list, so it has none. */
export function LinkedFilesSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const supported = useServerConfigs().get(environmentId)?.environment.capabilities.linkedFiles;
  return supported ? <LinkedFilesList environmentId={environmentId} /> : null;
}

function LinkedFilesList({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const files = useEnvironmentSettings(environmentId).linkedFiles;
  const states = useEnvironmentQuery(
    serverEnvironment.linkedFileStates({ environmentId, input: {} }),
  );
  const save = useSaveEnvironmentSettings(environmentId);
  const policy = useServerConfigs().get(environmentId)?.managedPolicy;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // A linked file opens to sandboxed threads and may leave the machine: providers authority too.
  const canWrite =
    useEnvironmentScope(environmentId, AuthProvidersManageScope) &&
    canWriteSettings &&
    !isManagedSettingPath(policy, "linkedFiles");
  const [editing, setEditing] = useState<{ readonly file: LinkedFile | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const write = async (previous: LinkedFile | null, next: LinkedFile | null) => {
    setSaving(true);
    const saved = await save({ linkedFiles: withLinkedFile(files, previous, next) });
    setSaving(false);
    if (saved) setEditing(null);
  };
  const form = (file: LinkedFile | null) => (
    <LinkedFileForm
      key={file?.path ?? ""}
      file={file}
      disabled={saving || !canWrite}
      onSave={(next) => void write(file, next)}
      onRemove={file === null ? undefined : () => void write(file, null)}
      onCancel={() => setEditing(null)}
    />
  );
  return (
    <SettingsSection
      title={m(LINKED_FILES_COPY.title)}
      description={m(LINKED_FILES_COPY.description)}
      headerAction={
        <Button
          size="sm"
          variant="outline"
          disabled={!canWrite || editing !== null || !canAddLinkedFile(files)}
          onClick={() => setEditing({ file: null })}
        >
          <PlusIcon />
          {m(LINKED_FILES_COPY.add)}
        </Button>
      }
    >
      <SettingsSearchTarget {...searchableSetting("linked-files")}>
        {files.length === 0 && editing === null ? (
          <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
            <T>No linked files yet.</T>
          </p>
        ) : null}
        {files.map((file) => {
          if (editing?.file?.path === file.path) return form(file);
          const problem = linkedFileProblem(file, states.data);
          return (
            <div
              key={file.path}
              data-slot="settings-row"
              className="flex items-center gap-3 px-3 py-3 sm:px-4"
            >
              <FileTextIcon aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-medium text-foreground">{file.label}</h3>
                <p className="break-all text-xs text-muted-foreground">
                  <bdi dir="ltr">{file.path}</bdi>
                </p>
                {file.shareWithCloud ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Shared with cloud threads</T>
                  </p>
                ) : null}
                {problem === undefined ? null : (
                  <p className="text-xs text-destructive">{m(problem)}</p>
                )}
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={!canWrite || editing !== null}
                onClick={() => setEditing({ file })}
              >
                <T>Edit</T>
              </Button>
            </div>
          );
        })}
        {editing?.file === null ? form(null) : null}
      </SettingsSearchTarget>
    </SettingsSection>
  );
}

function LinkedFileForm({
  file,
  disabled,
  onSave,
  onRemove,
  onCancel,
}: {
  readonly file: LinkedFile | null;
  readonly disabled: boolean;
  readonly onSave: (file: LinkedFile) => void;
  readonly onRemove: (() => void) | undefined;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [draft, setDraft] = useState(file ?? NEW_FILE);
  const next = linkedFileFrom(draft);
  const badPath = draft.path.trim() !== "" && linkedFileFrom({ ...draft, label: "label" }) === null;
  return (
    <form
      className="space-y-3 px-3 py-3 sm:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (next !== null && !disabled) onSave(next);
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-label`}>
          <T>Name</T>
        </Label>
        <Input
          id={`${id}-label`}
          autoFocus
          maxLength={64}
          placeholder={gt`Team names`}
          value={draft.label}
          onChange={(event) => setDraft({ ...draft, label: event.target.value })}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-path`}>
          <T>File path</T>
        </Label>
        <Input
          id={`${id}-path`}
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          placeholder="/home/user/team/names.txt"
          value={draft.path}
          aria-invalid={badPath}
          onChange={(event) => setDraft({ ...draft, path: event.target.value })}
        />
        <FieldProblem>{badPath ? m(LINKED_FILES_COPY.pathProblem) : null}</FieldProblem>
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${id}-share`}>{m(LINKED_FILES_COPY.share)}</Label>
          <p className="text-xs text-muted-foreground">{m(LINKED_FILES_COPY.shareDescription)}</p>
        </div>
        <Switch
          id={`${id}-share`}
          checked={draft.shareWithCloud}
          onCheckedChange={(shareWithCloud) => setDraft({ ...draft, shareWithCloud })}
        />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {onRemove === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="destructive-outline"
            disabled={disabled}
            onClick={onRemove}
          >
            <T>Remove</T>
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={disabled || next === null}>
          <T>Save</T>
        </Button>
      </div>
    </form>
  );
}
