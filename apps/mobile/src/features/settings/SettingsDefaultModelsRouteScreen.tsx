import type { StaticScreenProps } from "@react-navigation/native";
import {
  nextTextGeneratorId,
  TEXT_GENERATOR_PRESETS,
  textGeneratorBrand,
  textGeneratorDisplayName,
} from "@t3tools/client-runtime/text-generators";
import {
  isManagedSettingPath,
  TextGeneratorConfig,
  type ServerSettingsPatch,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
  type TextGeneratorModel,
} from "@t3tools/contracts";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import { getProviderOptionCurrentValue, pickModelSelection } from "@t3tools/shared/model";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { m } from "../../i18n/messages";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { textGeneratorModelsAtom, textGeneratorModelsKey } from "../../state/textGenerators";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  ProviderSettingsPage,
  SettingsError,
  SettingsTextInput,
  useEnvironmentSettingsWrite,
  useProviderEnvironment,
} from "./ProviderSettingsPage";
import {
  modelMenuActions,
  modelMenuLabel,
  modelMenuSelection,
  supportsTextGeneration,
  type ModelMenuGroup,
} from "./provider-instance-settings";
import type { SettingsTarget } from "./settings-environment-filter";

const decodeTextGenerator = Schema.decodeUnknownOption(TextGeneratorConfig);
const PRESET_BRANDS = new Set(["openai", "anthropic", "openrouter"]);
const MODEL_FILTER_THRESHOLD = 12;

export function SettingsDefaultModelsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  const { environmentId } = route.params;
  const { environment, providers, canWrite, canManage } = useProviderEnvironment(environmentId);
  const { write: writeSettings, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const config = useEnvironmentServerConfig(environmentId);
  if (!environment || !config) return <ProviderSettingsPage title={gt`Models`} connected={false} />;
  const settings = config.settings;
  const policy = config.managedPolicy;
  const managedNote = gt`Managed by ${{ organization: policy?.organization }}.`;
  const lockedBy = (path: string) => isManagedSettingPath(policy, path);
  const defaultLocked = lockedBy("defaultModelSelection");
  const fallbackLocked = lockedBy("fallbackModelSelection");
  const guideLocked = lockedBy("reviewGuideModelSelection");
  const generatorsLocked = lockedBy("textGenerators");
  const write = (patch: ServerSettingsPatch) => void writeSettings(patch);
  const groupsFor = (selected: ModelSelection | null, textOnly: boolean): ModelMenuGroup[] =>
    groupByProvider(buildModelOptions(config, selected, undefined, null)).flatMap((group) => {
      const models = group.models.filter(
        (model) => !textOnly || supportsTextGeneration(providers, model.selection),
      );
      return models.length > 0
        ? [
            {
              label: group.providerLabel,
              models: models.map((model) => ({ label: model.label, selection: model.selection })),
            },
          ]
        : [];
    });
  const generators = Object.entries(settings.textGenerators) as Array<
    [ProviderInstanceId, TextGeneratorConfig]
  >;
  return (
    <ProviderSettingsPage title={gt`Models`} connected>
      <SettingsError message={error} />
      <SettingsSection
        title={gt`New threads`}
        footer={gt`Projects and their t3.json can still pick their own model.`}
      >
        <ModelMenuRow
          label={gt`Default model`}
          {...(defaultLocked ? { description: managedNote } : {})}
          selected={settings.defaultModelSelection}
          emptyLabel={gt({ context: "model chosen automatically" })`Automatic`}
          groups={groupsFor(settings.defaultModelSelection, false)}
          disabled={!canWrite || pending || defaultLocked}
          onSelect={(selection) =>
            write({
              defaultModelSelection: selection
                ? pickModelSelection(
                    settings.defaultModelSelection,
                    selection.instanceId,
                    selection.model,
                  )
                : null,
            })
          }
        />
        <ModelOptionRows
          selection={settings.defaultModelSelection}
          providers={providers}
          disabled={!canWrite || pending || defaultLocked}
          onChange={(defaultModelSelection) => write({ defaultModelSelection })}
        />
        <ModelMenuRow
          label={gt`Fallback model`}
          description={
            fallbackLocked
              ? managedNote
              : gt`Used for new threads when the default model's provider is out of usage.`
          }
          selected={settings.fallbackModelSelection}
          emptyLabel={gt({ context: "no fallback model" })`None`}
          groups={groupsFor(settings.fallbackModelSelection, false)}
          disabled={!canWrite || pending || fallbackLocked}
          onSelect={(selection) =>
            write({
              fallbackModelSelection: selection
                ? pickModelSelection(
                    settings.fallbackModelSelection,
                    selection.instanceId,
                    selection.model,
                  )
                : null,
            })
          }
        />
        <ModelOptionRows
          selection={settings.fallbackModelSelection}
          providers={providers}
          disabled={!canWrite || pending || fallbackLocked}
          onChange={(fallbackModelSelection) => write({ fallbackModelSelection })}
        />
      </SettingsSection>
      {settings.reviewGuidesEnabled ? (
        <SettingsSection>
          <ModelMenuRow
            label={gt`Review guide model`}
            description={
              guideLocked
                ? managedNote
                : gt`Must be a coding agent: it reads the pull request over many steps. Off uses the writer model, or Codex or Claude if that model is a text generator.`
            }
            selected={settings.reviewGuideModelSelection}
            emptyLabel={gt`Off`}
            groups={groupsFor(settings.reviewGuideModelSelection, false)}
            disabled={!canWrite || pending || guideLocked}
            onSelect={(selection) =>
              write({
                reviewGuideModelSelection: selection
                  ? pickModelSelection(
                      settings.reviewGuideModelSelection,
                      selection.instanceId,
                      selection.model,
                    )
                  : null,
              })
            }
          />
          <ModelOptionRows
            selection={settings.reviewGuideModelSelection}
            providers={providers}
            disabled={!canWrite || pending || guideLocked}
            onChange={(reviewGuideModelSelection) => write({ reviewGuideModelSelection })}
          />
        </SettingsSection>
      ) : null}
      <TextGenerationModels
        environment={environment}
        generators={generators}
        providerGroups={(key) => groupsFor(settings[key], true)}
        disabled={(key) => !canWrite || pending || lockedBy(key)}
        managedNote={(key) => (lockedBy(key) ? managedNote : undefined)}
        onSelect={(key, selection) =>
          write({
            [key]: selection
              ? pickModelSelection(settings[key], selection.instanceId, selection.model)
              : null,
          })
        }
      />
      <TextGenerators
        environment={environment}
        generators={generators}
        disabled={!canManage || pending || generatorsLocked}
        {...(generatorsLocked ? { managedNote } : {})}
        write={writeSettings}
      />
    </ProviderSettingsPage>
  );
}

function ModelMenuRow(props: {
  readonly label: string;
  readonly description?: string;
  readonly selected: ModelSelection | null;
  /** Names the empty choice; without it the row offers none. */
  readonly emptyLabel?: string;
  readonly groups: ReadonlyArray<ModelMenuGroup>;
  readonly disabled: boolean;
  readonly onSelect: (selection: ModelSelection | null) => void;
}) {
  const current = props.selected
    ? modelMenuLabel(props.groups, props.selected)
    : (props.emptyLabel ?? "");
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={`${props.label}, ${current}`}
      title={props.label}
      actions={[
        ...(props.emptyLabel !== undefined
          ? [
              {
                id: "none",
                title: props.emptyLabel,
                state: props.selected ? ("off" as const) : ("on" as const),
                attributes: { disabled: props.disabled },
              },
            ]
          : []),
        ...modelMenuActions(props.groups, props.selected).map((action) => ({
          ...action,
          attributes: { disabled: props.disabled },
        })),
      ]}
      onPressAction={({ nativeEvent }) => {
        if (props.disabled) return;
        if (nativeEvent.event === "none") {
          if (props.selected) props.onSelect(null);
          return;
        }
        const selection = modelMenuSelection(props.groups, nativeEvent.event);
        if (selection) props.onSelect(selection);
      }}
    >
      <ListRowLayout
        label={props.label}
        {...(props.description ? { description: props.description } : {})}
        detail={current}
        wrapDetail
        disabled={props.disabled}
        accessory={<MenuChevron />}
      />
    </Menu>
  );
}

function MenuChevron() {
  return (
    <SymbolView
      name="chevron.down"
      size={14}
      tintColorClassName="accent-chevron"
      type="monochrome"
    />
  );
}

/** The chosen model's effort and other options, as the composer offers them. */
function ModelOptionRows(props: {
  readonly selection: ModelSelection | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const { selection } = props;
  if (!selection) return null;
  const capabilities = props.providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models.find((model) => model.slug === selection.model)?.capabilities;
  const descriptors = resolveProviderOptionDescriptors({
    capabilities,
    selections: selection.options,
  });
  const change = (id: string, value: string | boolean) => {
    const options = applyProviderOptionSelection(descriptors, { id, value });
    if (options) props.onChange({ ...selection, options });
  };
  return (
    <>
      {descriptors.map((descriptor) => {
        if (descriptor.type === "boolean") {
          return (
            <SettingsSwitchRow
              key={descriptor.id}
              label={descriptor.label}
              {...(descriptor.description ? { subtitle: descriptor.description } : {})}
              value={descriptor.currentValue === true}
              disabled={props.disabled}
              onValueChange={(value) => change(descriptor.id, value)}
            />
          );
        }
        const choices = selectableProviderOptionChoices(descriptor);
        const current = getProviderOptionCurrentValue(descriptor, selection);
        const currentLabel = choices.find((choice) => choice.id === current)?.label ?? "";
        return (
          <Menu
            key={descriptor.id}
            accessible
            accessibilityRole="button"
            accessibilityLabel={`${descriptor.label}, ${currentLabel}`}
            title={descriptor.label}
            actions={choices.map((choice) => ({
              id: choice.id,
              title: choice.label,
              state: choice.id === current ? ("on" as const) : ("off" as const),
              attributes: { disabled: props.disabled },
            }))}
            onPressAction={({ nativeEvent }) => {
              if (!props.disabled) change(descriptor.id, nativeEvent.event);
            }}
          >
            <ListRowLayout
              label={descriptor.label}
              detail={currentLabel}
              disabled={props.disabled}
              accessory={<MenuChevron />}
            />
          </Menu>
        );
      })}
    </>
  );
}

type TextModelKey =
  | "textGenerationModelSelection"
  | "sourceControlWriterModelSelection"
  | "speechPostProcessingModelSelection";

function TextGenerationModels(props: {
  readonly environment: SettingsTarget;
  readonly generators: ReadonlyArray<[ProviderInstanceId, TextGeneratorConfig]>;
  readonly providerGroups: (key: TextModelKey) => ReadonlyArray<ModelMenuGroup>;
  readonly disabled: (key: TextModelKey) => boolean;
  readonly managedNote: (key: TextModelKey) => string | undefined;
  readonly onSelect: (key: TextModelKey, selection: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props.environment;
  const settings = props.environment.serverConfig.settings;
  const query = useEnvironmentQuery(
    textGeneratorModelsAtom(textGeneratorModelsKey(environmentId, props.generators)),
  );
  const generatorGroups: ModelMenuGroup[] = (query.data ?? []).flatMap(({ id, models }) => {
    const config = props.generators.find(([candidate]) => candidate === id)?.[1];
    return config && models.length > 0
      ? [
          {
            label: textGeneratorDisplayName(config, messages),
            models: models.map((model) => ({
              label: model.name,
              selection: { instanceId: id, model: model.id },
            })),
          },
        ]
      : [];
  });
  const sameAsTextGeneration = gt({
    context: "model follows the text generation model",
  })`Same as text generation`;
  const row = (key: TextModelKey, label: string, emptyLabel?: string) => {
    const note = props.managedNote(key);
    return (
      <ModelMenuRow
        label={label}
        {...(note ? { description: note } : {})}
        selected={settings[key]}
        {...(emptyLabel ? { emptyLabel } : {})}
        groups={[...generatorGroups, ...props.providerGroups(key)]}
        disabled={props.disabled(key)}
        onSelect={(selection) => {
          if (selection || emptyLabel) props.onSelect(key, selection);
        }}
      />
    );
  };
  return (
    <SettingsSection
      title={gt`Text generation`}
      footer={gt`Writes thread titles and other short text. Commit messages and voice cleanup follow it unless they have their own model.`}
    >
      {row("textGenerationModelSelection", gt`Text generation model`)}
      {row(
        "sourceControlWriterModelSelection",
        gt`Commit messages and pull requests`,
        sameAsTextGeneration,
      )}
      {row("speechPostProcessingModelSelection", gt`Voice cleanup`, sameAsTextGeneration)}
    </SettingsSection>
  );
}

function TextGenerators(props: {
  readonly environment: SettingsTarget;
  readonly generators: ReadonlyArray<[ProviderInstanceId, TextGeneratorConfig]>;
  readonly disabled: boolean;
  readonly managedNote?: string;
  readonly write: (patch: ServerSettingsPatch) => Promise<boolean>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props.environment;
  const [editing, setEditing] = useState<ProviderInstanceId | "new" | null>(null);
  const [viewing, setViewing] = useState<ProviderInstanceId | null>(null);
  const models = useEnvironmentQuery(
    textGeneratorModelsAtom(textGeneratorModelsKey(environmentId, props.generators)),
  );
  const remove = (id: ProviderInstanceId, name: string) =>
    Dialog.alert(
      gt`Remove ${{ name }}?`,
      gt`This deletes the API key stored on ${{ environment: props.environment.label }}. Anything set to use this generator falls back to the text generation model.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () => void props.write({ textGenerators: { [id]: null } }),
        },
      ],
    );
  const form = (existing?: {
    readonly id: ProviderInstanceId;
    readonly config: TextGeneratorConfig;
  }) => (
    <TextGeneratorForm
      environment={props.environment}
      {...(existing ? { existing } : {})}
      onDone={() => setEditing(null)}
      onSaved={models.refresh}
      write={props.write}
    />
  );
  return (
    <SettingsSection
      title={gt`Text generators`}
      footer={
        props.managedNote ??
        gt`A model API that writes short text without starting a coding agent. Its key is stored on the environment.`
      }
    >
      {props.generators.map(([id, config]) => {
        const name = textGeneratorDisplayName(config, messages);
        const shown = viewing === id && config.enabled;
        return (
          <View key={id}>
            <ListRowLayout
              label={name}
              description={config.baseUrl.replace(/^https?:\/\//, "")}
              accessory={
                <View className="flex-row items-center gap-2">
                  <Menu
                    accessible
                    accessibilityRole="button"
                    accessibilityLabel={gt`${{ name }} options`}
                    title={name}
                    actions={[
                      {
                        id: "edit",
                        title: gt`Edit`,
                        image: "pencil",
                        attributes: { disabled: props.disabled },
                      },
                      {
                        id: "models",
                        title: shown ? gt`Hide models` : gt`Show models`,
                        attributes: { disabled: !config.enabled },
                      },
                      {
                        id: "remove",
                        title: gt`Remove`,
                        image: "trash",
                        attributes: { destructive: true, disabled: props.disabled },
                      },
                    ]}
                    onPressAction={({ nativeEvent }) => {
                      if (nativeEvent.event === "models") setViewing(shown ? null : id);
                      if (props.disabled) return;
                      if (nativeEvent.event === "edit") setEditing(id);
                      else if (nativeEvent.event === "remove") remove(id, name);
                    }}
                  >
                    <ControlPill icon="ellipsis" accessibilityLabel={gt`${{ name }} options`} />
                  </Menu>
                  <ThemedSwitch
                    accessibilityLabel={gt`Use ${{ name }}`}
                    disabled={props.disabled}
                    value={config.enabled}
                    onValueChange={(enabled) =>
                      void props.write({ textGenerators: { [id]: { ...config, enabled } } })
                    }
                  />
                </View>
              }
            />
            {editing === id ? form({ id, config }) : null}
            {shown ? (
              <GeneratorModelList
                models={models.data?.find((entry) => entry.id === id)?.models ?? null}
              />
            ) : null}
          </View>
        );
      })}
      {editing === "new" ? (
        form()
      ) : (
        <ListActionRow
          icon="plus"
          label={gt`Add generator`}
          disabled={props.disabled}
          onPress={() => setEditing("new")}
        />
      )}
    </SettingsSection>
  );
}

/** What a generator's API lists; the server already answered the model pickers with it. */
function GeneratorModelList(props: { readonly models: ReadonlyArray<TextGeneratorModel> | null }) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  if (props.models === null) return null;
  const query = filter.trim().toLowerCase();
  const shown = query
    ? props.models.filter(
        (model) =>
          model.name.toLowerCase().includes(query) || model.id.toLowerCase().includes(query),
      )
    : props.models;
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      {props.models.length > MODEL_FILTER_THRESHOLD ? (
        <SettingsTextInput
          accessibilityLabel={gt`Filter models`}
          placeholder={gt`Filter models`}
          value={filter}
          onChangeText={setFilter}
        />
      ) : null}
      {props.models.length === 0 ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`This generator lists no models.`}
        </Text>
      ) : (
        shown.map((model) => (
          <Text key={model.id} textRole="footnote" className="text-foreground" selectable>
            {model.name === model.id ? model.id : `${model.name} · ${model.id}`}
          </Text>
        ))
      )}
    </View>
  );
}

/**
 * Connect checks the settings by listing the service's models, then saves them. Editing keeps the
 * saved key unless a new one is typed: it arrives redacted, and sending the marker back keeps it.
 */
function TextGeneratorForm(props: {
  readonly environment: SettingsTarget;
  readonly existing?: { readonly id: ProviderInstanceId; readonly config: TextGeneratorConfig };
  readonly onDone: () => void;
  readonly onSaved: () => void;
  readonly write: (patch: ServerSettingsPatch) => Promise<boolean>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { providers } = useProviderEnvironment(props.environment.environmentId);
  const check = useAtomCommand(serverEnvironment.listTextGeneratorModels, {
    reportFailure: false,
    reportDefect: false,
  });
  const existing = props.existing?.config;
  const [preset, setPreset] = useState(TEXT_GENERATOR_PRESETS[0]!);
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? "");
  const [label, setLabel] = useState(existing?.label ?? "");
  const [apiKey, setApiKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showBaseUrl = existing
    ? !PRESET_BRANDS.has(textGeneratorBrand(existing))
    : preset.id === "custom";
  const keyRequired = !existing && preset.id !== "custom";
  const connect = async () => {
    const config = decodeTextGenerator({
      kind: existing?.kind ?? preset.kind,
      ...(label.trim() ? { label: label.trim() } : {}),
      baseUrl: showBaseUrl ? baseUrl.trim() : (existing?.baseUrl ?? preset.baseUrl),
      apiKey: apiKey.trim() || (existing?.apiKey ?? ""),
      enabled: existing?.enabled ?? true,
    });
    if (Option.isNone(config)) {
      setError(gt`Enter an http or https URL.`);
      return;
    }
    if (keyRequired && !apiKey.trim()) {
      setError(gt`Enter an API key.`);
      return;
    }
    const id =
      props.existing?.id ??
      nextTextGeneratorId(preset.id, props.environment.serverConfig.settings, providers);
    setChecking(true);
    setError(null);
    const result = await check({
      environmentId: props.environment.environmentId,
      input: { id, config: config.value },
    });
    if (result._tag === "Failure") {
      setChecking(false);
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error && !isAtomCommandInterrupted(result)
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : gt`Could not list this service's models. Check the key and URL.`,
      );
      return;
    }
    const saved = await props.write({ textGenerators: { [id]: config.value } });
    setChecking(false);
    if (!saved) return;
    props.onSaved();
    props.onDone();
  };
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      {existing ? null : (
        <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
          {TEXT_GENERATOR_PRESETS.map((candidate) => (
            <ControlPill
              key={candidate.id}
              variant={candidate.id === preset.id ? "primary" : "pill"}
              label={messages(candidate.label)}
              disabled={checking}
              onPress={() => {
                setPreset(candidate);
                setError(null);
              }}
            />
          ))}
        </View>
      )}
      {showBaseUrl ? (
        <SettingsTextInput
          accessibilityLabel={gt`Base URL`}
          placeholder={gt`Base URL, e.g. ${{ url: "http://localhost:11434/v1" }}`}
          keyboardType="url"
          editable={!checking}
          value={baseUrl}
          onChangeText={setBaseUrl}
        />
      ) : null}
      <SettingsTextInput
        accessibilityLabel={gt`Name (optional)`}
        placeholder={gt`Name (optional)`}
        autoCapitalize="sentences"
        editable={!checking}
        value={label}
        onChangeText={setLabel}
      />
      <SettingsTextInput
        accessibilityLabel={gt`API key`}
        placeholder={
          existing
            ? gt`Leave blank to keep the saved key`
            : keyRequired
              ? gt`API key`
              : gt`API key (optional)`
        }
        secureTextEntry
        editable={!checking}
        value={apiKey}
        onChangeText={setApiKey}
      />
      <SettingsError message={error} />
      <View className="flex-row justify-end gap-2">
        <ControlPill variant="pill" label={gt`Cancel`} disabled={checking} onPress={props.onDone} />
        <ControlPill
          variant="primary"
          label={checking ? gt`Checking…` : gt({ context: "verb, checks and saves" })`Connect`}
          disabled={checking}
          onPress={() => void connect()}
        />
      </View>
      {checking ? null : (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`Connect lists the service's models to check the key before saving it.`}
        </Text>
      )}
    </View>
  );
}
