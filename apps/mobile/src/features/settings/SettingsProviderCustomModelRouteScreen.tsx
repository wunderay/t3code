import { useNavigation, usePreventRemove, type StaticScreenProps } from "@react-navigation/native";
import {
  DESCRIPTOR_PRESETS_BY_KIND,
  type CustomModelDraft,
  type EditorDescriptor,
  definitionFromDraft,
  descriptorFromPreset,
  descriptorsFromCapabilities,
  draftFromDefinition,
  emptyEditorChoice,
  emptyEditorDescriptor,
  patchChoice,
  patchDescriptor,
  presetDescriptorPatch,
  resolveDescriptorPreset,
  validateDraft,
} from "@t3tools/client-runtime/custom-model-editor";
import {
  isManagedSettingPath,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type { CustomModelDefinition } from "@t3tools/shared/model";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { useProviderInstanceMutation } from "./ClaudeAccounts";
import { SettingsSection } from "./components/SettingsSection";
import {
  ProviderSettingsPage,
  SettingsError,
  SettingsTextInput,
  useProviderEnvironment,
} from "./ProviderSettingsPage";
import {
  instanceCustomModels,
  providerInstanceRows,
  withCustomModels,
} from "./provider-instance-settings";

const CUSTOM_ID = "__custom__";
const NO_DEFAULT = "__none__";

export function SettingsProviderCustomModelRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly slug: string;
}>) {
  const gt = useGT();
  const { environmentId, instanceId, slug } = route.params;
  const { environment, providers, canManage } = useProviderEnvironment(environmentId);
  const row = environment
    ? providerInstanceRows(
        environment.serverConfig.settings.providerInstances,
        providers,
        environment.serverConfig.managedPolicy,
      ).find((candidate) => candidate.instanceId === instanceId)
    : undefined;
  const entry = row
    ? instanceCustomModels(row.instance).find((model) => model.slug === slug)
    : undefined;
  if (!environment || !row || !entry) {
    return (
      <ProviderSettingsPage title={gt`Custom model`} connected={Boolean(environment)}>
        <Text className="px-2 text-base text-foreground-muted">{gt`This model was removed.`}</Text>
      </ProviderSettingsPage>
    );
  }
  return (
    <CustomModelForm
      environmentId={environmentId}
      instance={row.instance}
      entry={entry}
      builtInModels={(row.provider?.models ?? []).filter((model) => !model.isCustom)}
      locked={
        !canManage ||
        isManagedSettingPath(
          environment.serverConfig.managedPolicy,
          `providerInstances.${instanceId}`,
        )
      }
      instanceId={instanceId}
    />
  );
}

function CustomModelForm(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly entry: CustomModelDefinition;
  readonly builtInModels: ReadonlyArray<ServerProviderModel>;
  readonly locked: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const mutation = useProviderInstanceMutation({ environmentId: props.environmentId });
  const [draft, setDraft] = useState<CustomModelDraft>(() => draftFromDefinition(props.entry));
  const [dirty, setDirty] = useState(false);
  const saved = useRef(false);
  const driverKind = props.instance.driver;
  const presets = (DESCRIPTOR_PRESETS_BY_KIND[driverKind] ?? []).map((preset) =>
    resolveDescriptorPreset(preset, messages),
  );
  const copySources = props.builtInModels.filter(
    (model) => (model.capabilities?.optionDescriptors?.length ?? 0) > 0,
  );
  const update = (next: (current: CustomModelDraft) => CustomModelDraft) => {
    setDirty(true);
    setDraft(next);
  };
  const updateDescriptor = (key: string, patch: Partial<EditorDescriptor>) =>
    update((current) => patchDescriptor(current, key, patch));

  const save = async () => {
    const invalid = validateDraft(draft, messages);
    // An alert, not an inline error: the problem is often in an option scrolled out of view.
    if (invalid) {
      Dialog.alert(invalid);
      return;
    }
    const next = definitionFromDraft(draft);
    const models = instanceCustomModels(props.instance).map((entry) =>
      entry.slug === next.slug ? next : entry,
    );
    const ok = await mutation.run({
      operation: "upsert",
      instanceId: props.instanceId,
      instance: withCustomModels(props.instance, models),
    });
    if (!ok) return;
    saved.current = true;
    navigation.goBack();
  };

  const guarded = dirty || mutation.pending;
  usePreventRemove(guarded, ({ data }) => {
    if (saved.current) {
      navigation.dispatch(data.action);
      return;
    }
    if (mutation.pending) return;
    Dialog.alert(gt`Discard changes?`, gt`Your unsaved changes will be lost.`, [
      { text: gt`Keep editing`, style: "cancel" },
      {
        text: gt`Discard changes`,
        style: "destructive",
        onPress: () => navigation.dispatch(data.action),
      },
    ]);
  });

  const unusedPresets = presets.filter(
    (preset) => !draft.descriptors.some((descriptor) => descriptor.id === preset.id),
  );

  return (
    <ProviderSettingsPage
      title={gt`Custom model`}
      connected
      guardBack={guarded}
      actions={[
        {
          accessibilityLabel: gt({ context: "verb" })`Save`,
          icon: "checkmark",
          loading: mutation.pending,
          disabled: props.locked || mutation.pending,
          onPress: () => void save(),
        },
      ]}
    >
      {mutation.error ? (
        <SettingsSection>
          <View className="pt-3">
            <SettingsError message={mutation.error} />
          </View>
        </SettingsSection>
      ) : null}
      <SettingsSection>
        <ListRowLayout label={gt`Model id`} detail={draft.slug} />
        <Field label={gt`Display name`}>
          <SettingsTextInput
            accessibilityLabel={gt`Display name`}
            autoCapitalize="sentences"
            placeholder={draft.slug}
            value={draft.name}
            onChangeText={(name) => update((current) => ({ ...current, name }))}
          />
        </Field>
      </SettingsSection>
      <SettingsSection
        title={gt`Options shown in the composer`}
        trailing={
          copySources.length > 0 ? (
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Copy options from a built-in model`}
              title={gt`Copy options from a built-in model`}
              actions={copySources.map((model) => ({ id: model.slug, title: model.name }))}
              onPressAction={({ nativeEvent }) => {
                const model = copySources.find((source) => source.slug === nativeEvent.event);
                if (!model) return;
                update((current) => ({
                  ...current,
                  descriptors: descriptorsFromCapabilities(model.capabilities, driverKind),
                }));
              }}
            >
              <Text className="px-2 font-t3-medium text-primary-text">{gt`Copy from…`}</Text>
            </Menu>
          ) : undefined
        }
        {...(draft.descriptors.length === 0
          ? { footer: gt`No custom options. The composer uses the provider's default options.` }
          : {})}
      >
        {unusedPresets.map((preset) => (
          <ListActionRow
            key={preset.id}
            icon="plus"
            label={preset.label}
            onPress={() =>
              update((current) => ({
                ...current,
                descriptors: [...current.descriptors, descriptorFromPreset(preset)],
              }))
            }
          />
        ))}
        <ListActionRow
          icon="plus"
          label={gt`Custom option`}
          onPress={() =>
            update((current) => ({
              ...current,
              descriptors: [...current.descriptors, emptyEditorDescriptor()],
            }))
          }
        />
      </SettingsSection>
      {draft.descriptors.map((descriptor, index) => {
        const presetId = presets.some((preset) => preset.id === descriptor.id)
          ? descriptor.id
          : CUSTOM_ID;
        const defaultChoice = descriptor.choices.find((choice) => choice.isDefault);
        return (
          <SettingsSection key={descriptor.key} title={gt`Option ${{ number: index + 1 }}`}>
            {presets.length > 0 ? (
              <MenuRow
                label={gt`Option id`}
                value={presetId === CUSTOM_ID ? gt`Custom…` : descriptor.id}
                actions={[
                  ...presets.map((preset) => ({
                    id: preset.id,
                    title: preset.id,
                    subtitle: preset.label,
                    state: preset.id === presetId ? ("on" as const) : undefined,
                  })),
                  {
                    id: CUSTOM_ID,
                    title: gt`Custom…`,
                    state: presetId === CUSTOM_ID ? ("on" as const) : undefined,
                  },
                ]}
                onSelect={(id) => {
                  if (id === CUSTOM_ID) {
                    if (presetId !== CUSTOM_ID) updateDescriptor(descriptor.key, { id: "" });
                    return;
                  }
                  const preset = presets.find((candidate) => candidate.id === id);
                  if (preset) updateDescriptor(descriptor.key, presetDescriptorPatch(preset));
                }}
              />
            ) : null}
            {presetId === CUSTOM_ID ? (
              <Field label={gt`Option id`}>
                <SettingsTextInput
                  accessibilityLabel={gt`Option id`}
                  placeholder="optionId"
                  value={descriptor.id}
                  onChangeText={(id) => updateDescriptor(descriptor.key, { id })}
                />
              </Field>
            ) : null}
            <Field label={gt`Option label`}>
              <SettingsTextInput
                accessibilityLabel={gt`Option label`}
                autoCapitalize="sentences"
                placeholder={gt({ context: "noun, display name" })`Label`}
                value={descriptor.label}
                onChangeText={(label) => updateDescriptor(descriptor.key, { label })}
              />
            </Field>
            <MenuRow
              label={gt`Option type`}
              value={
                descriptor.type === "boolean"
                  ? gt({ context: "noun, on/off option type" })`Toggle`
                  : gt`Choices`
              }
              actions={[
                {
                  id: "select",
                  title: gt`Choices`,
                  state: descriptor.type === "select" ? ("on" as const) : undefined,
                },
                {
                  id: "boolean",
                  title: gt({ context: "noun, on/off option type" })`Toggle`,
                  state: descriptor.type === "boolean" ? ("on" as const) : undefined,
                },
              ]}
              onSelect={(type) =>
                updateDescriptor(descriptor.key, {
                  type: type === "boolean" ? "boolean" : "select",
                })
              }
            />
            {descriptor.type === "select" ? (
              <>
                {descriptor.choices.map((choice) => (
                  <View
                    key={choice.key}
                    className="flex-row items-center gap-2 border-t border-border-subtle px-4 py-3"
                  >
                    <View className="w-28">
                      <SettingsTextInput
                        accessibilityLabel={gt`Choice value`}
                        placeholder={gt({
                          context: "placeholder for a choice's stored value",
                        })`value`}
                        value={choice.id}
                        onChangeText={(id) =>
                          update((current) =>
                            patchChoice(current, descriptor.key, choice.key, { id }),
                          )
                        }
                      />
                    </View>
                    <View className="min-w-0 flex-1">
                      <SettingsTextInput
                        accessibilityLabel={gt`Choice label`}
                        autoCapitalize="sentences"
                        placeholder={gt({ context: "noun, display name" })`Label`}
                        value={choice.label}
                        onChangeText={(label) =>
                          update((current) =>
                            patchChoice(current, descriptor.key, choice.key, { label }),
                          )
                        }
                      />
                    </View>
                    <ControlPill
                      icon="xmark"
                      accessibilityLabel={gt`Remove choice`}
                      onPress={() =>
                        updateDescriptor(descriptor.key, {
                          choices: descriptor.choices.filter(
                            (candidate) => candidate.key !== choice.key,
                          ),
                        })
                      }
                    />
                  </View>
                ))}
                {descriptor.choices.length > 0 ? (
                  <MenuRow
                    label={gt`Default choice`}
                    value={defaultChoice ? defaultChoice.label || defaultChoice.id : gt`None`}
                    actions={[
                      ...descriptor.choices.map((choice) => ({
                        id: choice.key,
                        title: choice.label || choice.id || gt`Choice value`,
                        state: choice.isDefault ? ("on" as const) : undefined,
                      })),
                      {
                        id: NO_DEFAULT,
                        title: gt`None`,
                        state: defaultChoice ? undefined : ("on" as const),
                      },
                    ]}
                    onSelect={(key) =>
                      update((current) =>
                        key === NO_DEFAULT
                          ? patchDescriptor(current, descriptor.key, {
                              choices: descriptor.choices.map((choice) => ({
                                ...choice,
                                isDefault: false,
                              })),
                            })
                          : patchChoice(current, descriptor.key, key, { isDefault: true }),
                      )
                    }
                  />
                ) : null}
                <ListActionRow
                  icon="plus"
                  label={gt`Add choice`}
                  onPress={() =>
                    updateDescriptor(descriptor.key, {
                      choices: [...descriptor.choices, emptyEditorChoice()],
                    })
                  }
                />
              </>
            ) : null}
            <ListActionRow
              icon="trash"
              tone="danger"
              label={gt`Remove option ${{ number: index + 1 }}`}
              onPress={() =>
                update((current) => ({
                  ...current,
                  descriptors: current.descriptors.filter(
                    (candidate) => candidate.key !== descriptor.key,
                  ),
                }))
              }
            />
          </SettingsSection>
        );
      })}
    </ProviderSettingsPage>
  );
}

function Field(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
      <Text textRole="footnote" className="text-foreground-muted">
        {props.label}
      </Text>
      {props.children}
    </View>
  );
}

function MenuRow(props: {
  readonly label: string;
  readonly value: string;
  readonly actions: MenuAction[];
  readonly onSelect: (id: string) => void;
}) {
  const gt = useGT();
  return (
    <Menu
      actions={props.actions}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ label: props.label }}, ${{ value: props.value }}`}
        className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
      >
        <Text textRole="body" className="flex-1 text-foreground">
          {props.label}
        </Text>
        <Text textRole="footnote" className="shrink text-foreground-muted" numberOfLines={1}>
          {props.value}
        </Text>
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
    </Menu>
  );
}
