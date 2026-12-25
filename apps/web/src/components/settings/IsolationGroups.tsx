import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ThreadIsolationGroup } from "@t3tools/contracts/settings";
import {
  androidIsolationGroup,
  emptyIsolationGroup,
  GROUP_COPY,
  GROUP_FIELDS,
  newIsolationGroupName,
  toggleIsolationGroup,
} from "@t3tools/client-runtime/threadIsolation";
import { useGT, useMessages } from "gt-react";
import { LayersIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNativeFolderPicker } from "../../hooks/useNativeFolderPicker";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { ListEditor, useLatestEdit } from "./ThreadIsolationPolicyFields";

/** The groups a thread or Settings may switch on; Settings also makes, edits and deletes them. */
export function IsolationGroups({
  environmentId,
  chosen,
  editable,
  disabled,
  inheritance,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly chosen: ReadonlyArray<string>;
  readonly editable: boolean;
  readonly disabled: boolean;
  readonly inheritance: (label: string) => ReactNode;
  readonly onChange: (update: (chosen: ReadonlyArray<string>) => ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const groups = useEnvironmentSettings(
    environmentId,
    (settings) => settings.threadIsolationGroups,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const config = useServerConfigs().get(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const entries = Object.entries(groups);
  if (!config?.threadIsolation?.supportsGroups || (!editable && entries.length === 0)) return null;
  const locked =
    disabled ||
    !canWriteSettings ||
    !canManage ||
    isManagedSettingPath(config.managedPolicy, "threadIsolationGroups");
  const add = (group: ThreadIsolationGroup) =>
    updateSettings({ threadIsolationGroups: { [randomUUID()]: group } });
  const android = m(GROUP_COPY.android);
  const home = config.homeDirectory;
  return (
    <div className="space-y-2 py-3">
      <div className="flex items-center gap-2 font-semibold">
        <LayersIcon aria-hidden className="size-4 text-muted-foreground" />
        {m(GROUP_COPY.title)}
        {inheritance(m(GROUP_COPY.title))}
      </div>
      <p className="text-xs text-muted-foreground">{m(GROUP_COPY.description)}</p>
      {entries.map(([id, group]) => (
        <div key={id} className="space-y-2">
          <label className="flex items-center gap-2 text-xs">
            <Switch
              size="sm"
              checked={chosen.includes(id)}
              aria-label={group.name}
              disabled={disabled}
              onCheckedChange={() =>
                onChange((current) => toggleIsolationGroup(current, id, groups))
              }
            />
            {group.name}
          </label>
          {editable ? (
            <IsolationGroupEditor
              environmentId={environmentId}
              id={id}
              group={group}
              disabled={locked}
            />
          ) : null}
        </div>
      ))}
      {editable ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={locked}
            onClick={() => add(emptyIsolationGroup(newIsolationGroupName(gt`New group`, groups)))}
          >
            <PlusIcon aria-hidden />
            {gt`New group`}
          </Button>
          {home === undefined ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={locked}
              onClick={() =>
                add(
                  androidIsolationGroup(
                    newIsolationGroupName(android, groups),
                    config.environment.platform.os,
                    home,
                  ),
                )
              }
            >
              <PlusIcon aria-hidden />
              {android}
            </Button>
          )}
          {home === undefined ? null : (
            <p className="w-full text-xs text-muted-foreground">{m(GROUP_COPY.androidHint)}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

function IsolationGroupEditor({
  environmentId,
  id,
  group,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly group: ThreadIsolationGroup;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const browse = useNativeFolderPicker(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const { value, edit } = useLatestEdit(group, (next, _previous, options) =>
    updateSettings({ threadIsolationGroups: { [id]: next } }, options),
  );
  const rename = (input: HTMLInputElement) => {
    const name = input.value.trim();
    if (name === "") input.value = value.name;
    else if (name !== value.name) edit((current) => ({ ...current, name }));
  };
  const remove = async () => {
    const confirmed = await (requestConfirmDialog(
      gt`Delete ${{ name: value.name }}? Threads that use it lose what it allows.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (confirmed) updateSettings({ threadIsolationGroups: { [id]: null } });
  };
  return (
    <details className="rounded-lg border px-2.5 py-2">
      <summary className="cursor-pointer text-xs text-muted-foreground">
        {gt`Edit ${{ name: value.name }}`}
      </summary>
      <div className="space-y-3 pt-3">
        <Input
          key={value.name}
          size="sm"
          defaultValue={value.name}
          disabled={disabled}
          aria-label={gt`Group name`}
          onBlur={(event) => rename(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
          }}
        />
        {GROUP_FIELDS.map(({ key, label, placeholder, ...field }) => (
          <div key={key} className="space-y-1.5">
            <div className="text-xs font-medium">{m(label)}</div>
            <ListEditor
              listKey={key}
              entries={value[key]}
              wide
              showAdd
              disabled={disabled}
              label={m(label)}
              placeholder={placeholder}
              onBrowse={key.endsWith("Folders") ? browse : undefined}
              onChange={(update, options) =>
                edit((current) => ({ ...current, [key]: update(current[key]) ?? [] }), options)
              }
            />
            {"hint" in field ? (
              <p className="text-xs text-muted-foreground">{m(field.hint)}</p>
            ) : null}
          </div>
        ))}
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={disabled}
          onClick={() => void remove()}
        >
          {gt`Delete group`}
        </Button>
      </div>
    </details>
  );
}
