import { keybindingCommandLabel } from "@t3tools/client-runtime/contract-labels";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  KeybindingCommand,
  MAX_KEYBINDINGS_COUNT,
  STATIC_KEYBINDING_COMMANDS,
  type KeybindingRule,
} from "@t3tools/contracts/keybindings";
import type { ServerUpsertKeybindingInput } from "@t3tools/contracts/server";
import { projectScriptIdsInEnvironment } from "@t3tools/shared/projectScripts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsTextInput } from "./ProviderSettingsPage";
import { SettingsSection } from "./components/SettingsSection";
import { type SettingsTarget } from "./settings-environment-filter";
import {
  bindingDraft,
  bindingRows,
  shortcutConflicts,
  type BindingRow,
} from "./server-keybindings";

const isCommand = Schema.is(KeybindingCommand);
const whenExample = "!terminalFocus";
export function ServerKeybindings({ target }: { readonly target: SettingsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const {
    environmentId,
    serverConfig: { settings, keybindings },
  } = target;
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const save = useAtomCommand(serverEnvironment.upsertKeybinding);
  const remove = useAtomCommand(serverEnvironment.removeKeybinding);
  const [pending, setPending] = useState(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{
    command: KeybindingCommand;
    original?: BindingRow;
  } | null>(null);
  const projects = useProjects();
  const rows = bindingRows(keybindings);
  const original = editing?.original;
  const stale = original && !rows.some((row) => row.id === original.id);
  const disabled = !writable || pending || !!stale;
  const close = () => {
    setEditing(null);
    setAdding(false);
  };
  const change = async (input: ServerUpsertKeybindingInput | null) => {
    if (disabled || (!input && !original)) return;
    setPending(true);
    const request = input
      ? save({ environmentId, input })
      : remove({ environmentId, input: original!.rule });
    const result = await request.finally(() => setPending(false));
    if (result._tag === "Success") close();
  };
  const commands = adding
    ? [
        ...new Set([
          ...STATIC_KEYBINDING_COMMANDS,
          ...rows.map((row) => row.rule.command),
          ...projectScriptIdsInEnvironment(
            settings,
            projects.filter((p) => p.environmentId === environmentId),
          )
            .map((id) => "script." + id + ".run")
            .filter(isCommand),
        ]),
      ]
    : [];
  const matches = (command: KeybindingCommand, rule?: KeybindingRule) =>
    [command, keybindingCommandLabel(command, m), rule?.key, rule?.when]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  const items = adding
    ? commands
        .filter((command) => matches(command))
        .map((command) => ({ command, original: undefined }))
    : rows
        .filter((row) => matches(row.rule.command, row.rule))
        .map((row) => ({ command: row.rule.command, original: row }));
  return (
    <SettingsSection
      title={target.label}
      footer={
        !writable ? gt`This connection can view keybindings but cannot change them.` : undefined
      }
    >
      <View className="gap-2 p-4">
        {editing ? (
          <BindingEditor
            key={original?.id ?? editing.command}
            command={editing.command}
            original={original}
            rows={rows}
            disabled={disabled}
            stale={!!stale}
            pending={pending}
            close={close}
            change={(input) => void change(input)}
          />
        ) : (
          <>
            <Button
              label={adding ? gt`Cancel` : gt`Add keybinding`}
              disabled={!adding && (!writable || keybindings.length >= MAX_KEYBINDINGS_COUNT)}
              onPress={() => {
                setAdding(!adding);
                setQuery("");
              }}
            />
            <SettingsTextInput
              accessibilityLabel={gt`Search keybindings`}
              placeholder={gt`Search keybindings`}
              value={query}
              onChangeText={setQuery}
            />
            {adding ? <Text className="text-sm text-foreground-muted">{gt`Command`}</Text> : null}
            {items.map(({ command, original: row }) => (
              <Pressable
                accessibilityRole="button"
                className="gap-1 border-b border-border-subtle py-3 active:bg-subtle"
                key={row?.id ?? command}
                onPress={() => setEditing({ command, ...(row ? { original: row } : {}) })}
              >
                <Text className="text-base text-foreground">
                  {keybindingCommandLabel(command, m)}
                </Text>
                {row ? (
                  <Text className="text-sm text-foreground-muted">
                    {row.unassigned
                      ? gt`Unassigned`
                      : [row.rule.key, row.rule.when].filter(Boolean).join(" · ")}
                  </Text>
                ) : null}
              </Pressable>
            ))}
            {!items.length ? (
              <Text className="text-sm text-foreground-muted">{gt`No keybindings match your search.`}</Text>
            ) : null}
          </>
        )}
      </View>
    </SettingsSection>
  );
}

function BindingEditor({
  command,
  original,
  rows,
  disabled,
  pending,
  stale,
  close,
  change,
}: {
  readonly command: KeybindingCommand;
  readonly original: BindingRow | undefined;
  readonly rows: readonly BindingRow[];
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly stale: boolean;
  readonly close: () => void;
  readonly change: (value: ServerUpsertKeybindingInput | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [key, setKey] = useState(original?.rule.key ?? "");
  const [when, setWhen] = useState(
    original?.unassigned ? (original.reset?.when ?? "") : (original?.rule.when ?? ""),
  );
  const [confirm, setConfirm] = useState(false);
  const draft = bindingDraft(command, key, when);
  const conflicts = draft ? shortcutConflicts(rows, draft, original?.id) : [];
  const save = (next: KeybindingRule) =>
    change({ ...next, ...(original ? { replace: original.rule } : {}) });
  const label = keybindingCommandLabel(command, m);
  return (
    <>
      <Text className="font-t3-medium text-base text-foreground">{label}</Text>
      <Text className="text-xs text-foreground-muted">{command}</Text>
      <Text className="text-sm text-foreground-muted">{gt`Keybinding`}</Text>
      <SettingsTextInput
        accessibilityLabel={gt`Keybinding for ${{ command: label }}`}
        editable={!disabled}
        value={key}
        onChangeText={(value) => {
          setKey(value);
          setConfirm(false);
        }}
        placeholder="ctrl+shift+k"
      />
      <Text className="text-sm text-foreground-muted">{gt`When expression`}</Text>
      <SettingsTextInput
        accessibilityLabel={gt`When expression`}
        editable={!disabled}
        value={when}
        onChangeText={(value) => {
          setWhen(value);
          setConfirm(false);
        }}
        placeholder={whenExample}
      />
      {(!draft && key.length > 0) || stale ? (
        <Text className="text-sm text-danger-foreground">
          {stale ? gt`The keybinding was not saved.` : gt`Invalid keybinding.`}
        </Text>
      ) : null}
      {conflicts.length ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Conflicts with ${{ commands: conflicts.map((c) => keybindingCommandLabel(c, m)).join(", ") }}.`}{" "}
          {gt`The most recent matching binding wins when both conditions can apply.`}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label={gt`Cancel`} disabled={pending} onPress={close} />
        <Button
          label={gt`Save`}
          tone="primary"
          disabled={disabled || !draft || JSON.stringify(draft) === original?.id}
          onPress={() => {
            if (draft) save(draft);
          }}
        />
        {!original?.isDefault && original?.reset ? (
          <Button
            label={gt`Reset to default`}
            disabled={disabled}
            onPress={() => save(original.reset!)}
          />
        ) : null}
        {original && !original.unassigned ? (
          <Button
            label={
              confirm
                ? gt`Confirm`
                : original.isDefault
                  ? gt({ context: "verb, removes the key from a keyboard shortcut" })`Unassign`
                  : gt`Remove`
            }
            tone="danger"
            disabled={disabled}
            onPress={() => {
              if (!confirm) setConfirm(true);
              else if (original.isDefault) save({ ...original.rule, when: "false" });
              else change(null);
            }}
          />
        ) : null}
      </View>
    </>
  );
}
