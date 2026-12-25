import {
  androidIsolationGroup,
  emptyIsolationGroup,
  GROUP_COPY,
  GROUP_FIELDS,
  newIsolationGroupName,
  toggleIsolationGroup,
} from "@t3tools/client-runtime/threadIsolation";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerSettingsPatch, ThreadIsolationGroup } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react-native";
import { Fragment, type ReactNode, useState } from "react";

import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { uuidv4 } from "../../../lib/uuid";
import { IsolationListField } from "./IsolationAccessFields";
import { SettingField } from "./SettingField";
import { SettingsSection } from "./SettingsSection";

/** The groups a thread or Settings may switch on; with `write`, also made, edited and deleted. */
export function IsolationGroups(props: {
  readonly config: Pick<
    ServerConfig,
    "environment" | "homeDirectory" | "managedPolicy" | "settings" | "threadIsolation"
  >;
  readonly chosen: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (chosen: ReadonlyArray<string>) => void;
  readonly write?: (patch: ServerSettingsPatch) => void;
  readonly reset?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState<string | null>(null);
  const { chosen, config, disabled, write } = props;
  const groups = config.settings.threadIsolationGroups;
  const entries = Object.entries(groups);
  if (!config.threadIsolation?.supportsGroups || (!write && entries.length === 0)) return null;
  const locked = disabled || isManagedSettingPath(config.managedPolicy, "threadIsolationGroups");
  const put = (id: string, group: ThreadIsolationGroup | null) =>
    write?.({ threadIsolationGroups: { [id]: group } });
  const editor = (id: string, group: ThreadIsolationGroup) => (
    <>
      <SettingField
        label={gt`Group name`}
        value={group.name}
        disabled={locked}
        onSave={(name) => {
          if (name) put(id, { ...group, name });
        }}
      />
      {GROUP_FIELDS.map(({ key, label, ...field }) => (
        <IsolationListField
          key={key}
          listKey={key}
          label={m(label)}
          description={[
            ...(key.endsWith("Folders") ? [`${gt`One path per line`}.`] : []),
            ...("hint" in field ? [m(field.hint)] : []),
          ].join(" ")}
          entries={group[key]}
          disabled={locked}
          onSave={(list) => put(id, { ...group, [key]: list })}
        />
      ))}
      <ListActionRow
        icon="trash"
        tone="danger"
        label={gt`Delete group`}
        disabled={locked}
        onPress={() =>
          Dialog.confirm({
            title: gt`Delete ${{ name: group.name }}? Threads that use it lose what it allows.`,
            confirmText: gt`Delete group`,
            destructive: true,
            onConfirm: () => put(id, null),
          })
        }
      />
    </>
  );
  const home = config.homeDirectory;
  const android = m(GROUP_COPY.android);
  return (
    <SettingsSection title={m(GROUP_COPY.title)} footer={m(GROUP_COPY.description)}>
      {entries.flatMap(([id, group]) => [
        <ListToggleRow
          key={id}
          label={group.name}
          value={chosen.includes(id)}
          disabled={disabled}
          onValueChange={() => props.onChange(toggleIsolationGroup(chosen, id, groups))}
        />,
        write ? (
          <ListActionRow
            key={`${id}:edit`}
            icon={open === id ? "chevron.down" : "chevron.right"}
            label={gt`Edit ${{ name: group.name }}`}
            onPress={() => setOpen(open === id ? null : id)}
          />
        ) : null,
        write && open === id ? <Fragment key={`${id}:fields`}>{editor(id, group)}</Fragment> : null,
      ])}
      {write ? (
        <ListActionRow
          icon="plus"
          label={gt`New group`}
          disabled={locked}
          onPress={() =>
            put(uuidv4(), emptyIsolationGroup(newIsolationGroupName(gt`New group`, groups)))
          }
        />
      ) : null}
      {write && home !== undefined ? (
        <ListActionRow
          icon="plus"
          label={android}
          description={m(GROUP_COPY.androidHint)}
          disabled={locked}
          onPress={() =>
            put(
              uuidv4(),
              androidIsolationGroup(
                newIsolationGroupName(android, groups),
                config.environment.platform.os,
                home,
              ),
            )
          }
        />
      ) : null}
      {props.reset}
    </SettingsSection>
  );
}
