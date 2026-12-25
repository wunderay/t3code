import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import { textGeneratorDisplayName } from "@t3tools/client-runtime/text-generators";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { TextGeneratorConfig, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import { getProviderOptionCurrentValue, pickModelSelection } from "@t3tools/shared/model";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { enabledTextGeneratorCatalog } from "../../state/textGenerators";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  ProviderSettingsPage,
  SettingsError,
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
import { textGeneratorModels } from "./textGenerators";

export function SettingsDefaultModelsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  const { environmentId } = route.params;
  const { environment, providers, canWrite } = useProviderEnvironment(environmentId);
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
  const { enabled, key } = enabledTextGeneratorCatalog(environmentId, props.generators);
  const results = useAtomValue(textGeneratorModels.catalogAtom(key));
  const generatorGroups: ModelMenuGroup[] = enabled.flatMap(([id, config], index) => {
    const result = results[index];
    const models = result && AsyncResult.isSuccess(result) ? result.value : [];
    return models.length > 0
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
