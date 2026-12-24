import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { usageAccessReadsLabel } from "@t3tools/client-runtime/state/usage-access";
import {
  defaultInstanceIdForDriver,
  isManagedSettingPath,
  resolveProviderInstanceEnabled,
  type EnvironmentId,
  type LocalModel,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import type { CustomModelDefinition } from "@t3tools/shared/model";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { msg, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { usageProviderKind } from "../usage/usageProviders";
import { useSettingsAction } from "./useSettingsAction";
import { ProviderRuntime } from "./ProviderRuntime";
import { AcpRegistrySettings } from "./AcpRegistrySettings";
import { useProviderInstanceMutation } from "./ClaudeAccounts";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  ProviderSettingsPage,
  SettingsError,
  SettingsTextInput,
  useProviderEnvironment,
} from "./ProviderSettingsPage";
import {
  addCustomModel,
  enabledChangePatch,
  instanceCustomModels,
  MAX_CUSTOM_MODEL_LENGTH,
  parseAccentColorDraft,
  providerInstanceRows,
  registryAgentId,
  removedCustomModelPatch,
  withCustomModels,
  withInstanceField,
} from "./provider-instance-settings";

const ACCENT_COLORS = [
  { value: "#2563eb", label: msg("Blue") },
  { value: "#7c3aed", label: msg("Purple") },
  { value: "#db2777", label: msg("Pink") },
  { value: "#dc2626", label: msg("Red") },
  { value: "#ea580c", label: msg("Orange") },
  { value: "#ca8a04", label: msg("Yellow") },
  { value: "#16a34a", label: msg("Green") },
  { value: "#0d9488", label: msg("Teal") },
] as const;

const MODEL_FILTER_THRESHOLD = 12;

const managedSetup = (instance: ProviderInstanceConfig) =>
  instance.config !== null &&
  typeof instance.config === "object" &&
  (instance.config as Record<string, unknown>).setupMode === "managed";
const NO_LOCAL_MODELS: ReadonlyArray<LocalModel> = [];

export function SettingsProviderInstanceRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  /** Why the install the Add page started did not start. */
  readonly installError?: string;
}>) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const { environmentId, instanceId } = route.params;
  const { environment, providers, canWrite, canManage } = useProviderEnvironment(environmentId);
  const row = environment
    ? providerInstanceRows(
        environment.serverConfig.settings.providerInstances,
        providers,
        environment.serverConfig.managedPolicy,
      ).find((candidate) => candidate.instanceId === instanceId)
    : undefined;
  const mutation = useProviderInstanceMutation({ environmentId });
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "model visibility update",
  });
  const uninstallAgent = useAtomCommand(serverEnvironment.uninstallAcpRegistryManagedBinary, {
    reportFailure: false,
    reportDefect: false,
  });
  const [errorAt, setErrorAt] = useState<"provider" | "models" | "remove" | "runtime">("provider");
  const name = row
    ? resolveProviderInstanceDisplayName(
        row.provider ?? {
          instanceId,
          driver: row.instance.driver,
          ...(row.instance.displayName ? { displayName: row.instance.displayName } : {}),
        },
      )
    : instanceId;
  if (!environment || !row) {
    return (
      <ProviderSettingsPage title={name} connected={Boolean(environment)}>
        <Text className="px-2 text-base text-foreground-muted">{gt`This provider was removed.`}</Text>
      </ProviderSettingsPage>
    );
  }
  const settings = environment.serverConfig.settings;
  const policy = environment.serverConfig.managedPolicy;
  const managedNote = gt`Managed by ${{ organization: policy?.organization }}.`;
  const policyLocked = isManagedSettingPath(policy, `providerInstances.${instanceId}`);
  const locked = !canManage || policyLocked;
  const preferencesLocked = isManagedSettingPath(policy, `providerModelPreferences.${instanceId}`);
  const disabled = locked || mutation.pending;
  const run = (at: typeof errorAt, ...args: Parameters<typeof mutation.run>) => {
    setErrorAt(at);
    return mutation.run(...args);
  };
  const save = (instance: ProviderInstanceConfig, patch = {}) =>
    run("provider", { operation: "upsert", instanceId, instance }, patch);
  const errorFor = (at: typeof errorAt) => (errorAt === at ? mutation.error : null);
  const enabled = resolveProviderInstanceEnabled(row.instance);
  const usageKind = usageProviderKind(row.instance.driver);
  const isDefault = instanceId === defaultInstanceIdForDriver(row.instance.driver);
  const removable = !locked && !isDefault;
  const resettable = !locked && isDefault && Object.hasOwn(settings.providerInstances, instanceId);
  const preferences = resolveModelPreferences(settings);
  const removeInstance = async () => {
    const removed = await run("remove", { operation: "remove", instanceId });
    if (!removed) return;
    navigation.goBack();
    const agentId = registryAgentId(row.instance);
    if (agentId === null) return;
    // Concurrent removals race client snapshots; the server decides whether the agent is still used.
    const result = await uninstallAgent({ environmentId, input: { agentId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`${{ name }} was removed, but its installed files remain`,
        failure instanceof Error
          ? (errorDisplayMessage(failure, messages) ?? failure.message)
          : gt`T3 Code could not delete the agent it installed.`,
      );
    }
  };
  const remove = () =>
    Dialog.alert(
      gt`Remove ${{ name }}?`,
      gt`It leaves the model picker on ${{ environment: environment.label }}. Threads that used it keep their history.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Remove`, style: "destructive", onPress: () => void removeInstance() },
      ],
    );
  const resetTurnsOff = enabled && !resolveProviderInstanceEnabled({ driver: row.instance.driver });
  const reset = () =>
    Dialog.alert(
      gt`Reset ${{ name }} to its defaults?`,
      [
        gt`Its name, colour, custom models and other settings on ${{ environment: environment.label }} go back to how T3 Code ships them.`,
        ...(resetTurnsOff ? [gt`It will also be turned off.`] : []),
      ].join(" "),
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt({ context: "verb, restores defaults" })`Reset`,
          style: "destructive",
          onPress: () => void run("remove", { operation: "remove", instanceId }),
        },
      ],
    );

  return (
    <ProviderSettingsPage title={name} connected>
      <SettingsSection
        title={gt({ context: "settings section title" })`Provider`}
        {...(policyLocked ? { footer: managedNote } : {})}
      >
        <SettingsSwitchRow
          label={gt`Use ${{ provider: name }}`}
          subtitle={
            row.provider?.message ??
            (enabled ? gt`Offered in the model picker.` : gt`Hidden from the model picker.`)
          }
          value={enabled}
          disabled={disabled}
          onValueChange={(value) =>
            void save(
              { ...row.instance, enabled: value },
              enabledChangePatch(settings, instanceId, value, canWrite),
            )
          }
        />
        <NameField
          key={row.instance.displayName ?? ""}
          value={row.instance.displayName ?? ""}
          placeholder={row.provider?.displayName ?? row.instance.driver}
          disabled={disabled}
          onSave={(value) => void save(withInstanceField(row.instance, "displayName", value))}
        />
        <AccentColorRow
          value={row.instance.accentColor}
          disabled={disabled}
          onChange={(value) => void save(withInstanceField(row.instance, "accentColor", value))}
        />
        <SettingsError message={errorFor("provider")} />
      </SettingsSection>
      {usageKind ? (
        <SettingsSection
          title={gt`Usage`}
          footer={gt`Lets T3 Code read this agent's usage on ${{ environment: environment.label }} for the Usage tab.`}
        >
          <SettingsSwitchRow
            label={gt`Read usage`}
            subtitle={usageAccessReadsLabel(row.instance.driver, messages)}
            value={row.instance.usageAccess === "allowed"}
            disabled={disabled}
            onValueChange={(value) =>
              void save({ ...row.instance, usageAccess: value ? "allowed" : "denied" })
            }
          />
        </SettingsSection>
      ) : null}
      {row.instance.driver === "acpRegistry" ? (
        <AcpRegistrySettings
          key={JSON.stringify(["acp", environmentId, instanceId])}
          environmentId={environmentId}
          provider={row.provider}
          disabled={disabled}
        />
      ) : null}
      {row.provider?.setup?.canInstall ||
      (row.instance.driver === "codex" && managedSetup(row.instance)) ? (
        <ManagedInstall
          name={name}
          environmentLabel={environment.label}
          environmentId={environmentId}
          instanceId={instanceId}
          disabled={disabled}
          initialError={route.params.installError ?? null}
        />
      ) : null}
      <ProviderRuntime
        key={JSON.stringify([environmentId, instanceId])}
        environment={environment}
        instance={row.instance}
        disabled={disabled}
        error={errorFor("runtime")}
        save={(instance) => run("runtime", { operation: "upsert", instanceId, instance })}
      />
      <ProviderModels
        instance={row.instance}
        reportedModels={row.provider?.models ?? []}
        hiddenModels={preferences.providerModelPreferences[instanceId]?.hiddenModels ?? []}
        hidingDisabled={!canWrite || preferencesLocked}
        {...(preferencesLocked ? { managedNote } : {})}
        disabled={disabled}
        error={errorFor("models")}
        onSetHidden={(models, hidden) =>
          void saveSettings({
            environmentId,
            input: {
              patch: {
                setModelsHidden: models.map((model) => ({ provider: instanceId, model, hidden })),
              },
            },
          })
        }
        onSaveCustomModels={(models, patch) =>
          run(
            "models",
            {
              operation: "upsert",
              instanceId,
              instance: withCustomModels(row.instance, models),
            },
            patch,
          )
        }
        removedModelPatch={(slug) => removedCustomModelPatch(preferences, instanceId, slug)}
        onEditCustomModel={
          locked
            ? undefined
            : (slug) =>
                navigation.navigate("SettingsProviderCustomModel", {
                  environmentId,
                  instanceId,
                  slug,
                })
        }
      />
      {row.instance.driver === "opencode" ? (
        <LocalModels environmentId={environmentId} instanceId={instanceId} />
      ) : null}
      {removable || resettable ? (
        <SettingsSection>
          <ListActionRow
            icon={removable ? "trash" : "arrow.uturn.backward"}
            tone="danger"
            label={removable ? gt`Remove provider` : gt`Reset to defaults`}
            disabled={mutation.pending}
            onPress={removable ? remove : reset}
          />
          <SettingsError message={errorFor("remove")} />
        </SettingsSection>
      ) : null}
    </ProviderSettingsPage>
  );
}

function NameField(props: {
  readonly value: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onSave: (value: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.value);
  const commit = () => {
    if (draft.trim() !== props.value) props.onSave(draft);
  };
  return (
    <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
      <Text textRole="footnote" className="text-foreground-muted">
        {gt`Name`}
      </Text>
      <SettingsTextInput
        accessibilityLabel={gt`Name`}
        autoCapitalize="sentences"
        placeholder={props.placeholder}
        editable={!props.disabled}
        value={draft}
        returnKeyType="done"
        onChangeText={setDraft}
        onSubmitEditing={commit}
        onEndEditing={commit}
      />
    </View>
  );
}

function AccentColorRow(props: {
  readonly value: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string | undefined) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const current = props.value?.toLowerCase();
  const custom =
    current && !ACCENT_COLORS.some((color) => color.value === current) ? props.value : undefined;
  const swatch = (value: string, label: string, selected: boolean, onPress?: () => void) => (
    <Pressable
      key={value}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={onPress}
      className={selected ? "rounded-full border-2 border-foreground p-0.5" : "p-1"}
    >
      <View className="size-7 rounded-full" style={{ backgroundColor: value }} />
    </Pressable>
  );
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <Text textRole="footnote" className="text-foreground-muted">
        {gt`Accent colour`}
      </Text>
      <View accessibilityRole="radiogroup" className="flex-row flex-wrap items-center gap-2.5">
        {ACCENT_COLORS.map((color) =>
          swatch(color.value, messages(color.label), current === color.value, () =>
            props.onChange(color.value),
          ),
        )}
        {custom ? swatch(custom, gt`Custom colour`, true) : null}
        <AccentHexField
          key={props.value ?? ""}
          value={props.value ?? ""}
          disabled={props.disabled}
          onChange={props.onChange}
        />
        <ControlPill
          variant={props.value ? "pill" : "primary"}
          label={gt({ context: "use the provider's own colour" })`Default`}
          disabled={props.disabled}
          onPress={() => {
            if (props.value) props.onChange(undefined);
          }}
        />
      </View>
    </View>
  );
}

/** Any colour web's picker can make, typed as hex; an invalid draft returns to the saved one. */
function AccentHexField(props: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.value);
  // Submit is followed by end-editing; only the first of them saves an edit.
  const edited = useRef(false);
  const commit = () => {
    if (!edited.current) return;
    edited.current = false;
    const parsed = parseAccentColorDraft(draft);
    if (parsed === null) setDraft(props.value);
    else if (parsed !== props.value.toLowerCase()) props.onChange(parsed);
  };
  return (
    <SettingsTextInput
      accessibilityLabel={gt`Custom hex colour`}
      placeholder="#rrggbb"
      editable={!props.disabled}
      value={draft}
      maxLength={7}
      returnKeyType="done"
      onChangeText={(text) => {
        edited.current = true;
        setDraft(text);
      }}
      onSubmitEditing={commit}
      onEndEditing={commit}
      style={{ width: 96 }}
    />
  );
}

function ProviderModels(props: {
  readonly instance: ProviderInstanceConfig;
  readonly reportedModels: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly isCustom: boolean;
  }>;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly hidingDisabled: boolean;
  readonly managedNote?: string;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly onSetHidden: (models: ReadonlyArray<string>, hidden: boolean) => void;
  readonly onSaveCustomModels: (
    models: ReadonlyArray<CustomModelDefinition>,
    patch?: ServerSettingsPatch,
  ) => Promise<boolean>;
  readonly removedModelPatch: (slug: string) => ServerSettingsPatch;
  /** Absent where the provider's settings are locked. */
  readonly onEditCustomModel: ((slug: string) => void) | undefined;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const customModels = instanceCustomModels(props.instance);
  const builtIn = props.reportedModels.filter((model) => !model.isCustom);
  const hidden = new Set(props.hiddenModels);
  const query = filter.trim().toLowerCase();
  const shown = query
    ? builtIn.filter(
        (model) =>
          model.name.toLowerCase().includes(query) || model.slug.toLowerCase().includes(query),
      )
    : builtIn;
  const shownHidden = shown.filter((model) => hidden.has(model.slug));
  const add = () => {
    const result = addCustomModel(
      customModels,
      builtIn.map((model) => model.slug),
      input,
    );
    if ("error" in result) {
      setError(
        result.error === "empty"
          ? gt`Enter a model id.`
          : result.error === "too-long"
            ? gt`Model ids must be ${{ max: MAX_CUSTOM_MODEL_LENGTH }} characters or less.`
            : gt`This provider already lists that model.`,
      );
      return;
    }
    setError(null);
    void props.onSaveCustomModels(result.models).then((saved) => {
      if (saved) setInput("");
    });
  };
  return (
    <>
      {builtIn.length > 0 ? (
        <SettingsSection
          title={gt`Models`}
          footer={
            props.managedNote ??
            gt`Hidden models stay out of the model picker until you show them again.`
          }
        >
          {builtIn.length > MODEL_FILTER_THRESHOLD ? (
            <View className="px-4 py-3">
              <SettingsTextInput
                accessibilityLabel={gt`Filter models`}
                placeholder={gt`Filter models`}
                value={filter}
                onChangeText={setFilter}
              />
            </View>
          ) : null}
          {shown.length > 1 ? (
            <ListActionRow
              icon={shownHidden.length > 0 ? { ios: "eye", android: "visibility" } : "eye.slash"}
              label={shownHidden.length > 0 ? gt`Show all` : gt`Hide all`}
              disabled={props.hidingDisabled}
              onPress={() =>
                props.onSetHidden(
                  (shownHidden.length > 0 ? shownHidden : shown).map((model) => model.slug),
                  shownHidden.length === 0,
                )
              }
            />
          ) : null}
          {shown.map((model) => (
            <SettingsSwitchRow
              key={model.slug}
              label={model.name}
              subtitle={model.name === model.slug ? undefined : model.slug}
              value={!hidden.has(model.slug)}
              disabled={props.hidingDisabled}
              onValueChange={(value) => props.onSetHidden([model.slug], !value)}
            />
          ))}
        </SettingsSection>
      ) : null}
      {props.instance.driver === "antigravity" ? null : (
        <SettingsSection
          title={gt`Custom models`}
          footer={gt`Model ids this provider accepts but does not list.`}
        >
          {customModels.map((model) => (
            <CustomModelRow
              key={model.slug}
              model={model}
              disabled={props.disabled}
              onEdit={props.onEditCustomModel}
              onRemove={() =>
                void props.onSaveCustomModels(
                  customModels.filter((entry) => entry.slug !== model.slug),
                  props.removedModelPatch(model.slug),
                )
              }
            />
          ))}
          <View className="flex-row items-center gap-2 px-4 py-3">
            <View className="min-w-0 flex-1">
              <SettingsTextInput
                accessibilityLabel={gt`Model id`}
                placeholder={gt`Model id`}
                editable={!props.disabled}
                value={input}
                onChangeText={(value) => {
                  setInput(value);
                  setError(null);
                }}
                onSubmitEditing={add}
              />
            </View>
            <ControlPill
              variant="primary"
              label={gt`Add`}
              disabled={props.disabled || input.trim().length === 0}
              onPress={add}
            />
          </View>
          <SettingsError message={error ?? props.error} />
        </SettingsSection>
      )}
    </>
  );
}

/** Tapping the row opens the model's editor; Remove stays beside it. */
function CustomModelRow(props: {
  readonly model: CustomModelDefinition;
  readonly disabled: boolean;
  readonly onEdit: ((slug: string) => void) | undefined;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { model, onEdit } = props;
  const content = (
    <ListRowLayout
      label={model.name}
      description={model.name === model.slug ? undefined : model.slug}
    />
  );
  return (
    <View className="flex-row items-center pr-4">
      {onEdit ? (
        <Pressable
          className="min-w-0 flex-1 active:opacity-70"
          accessibilityRole="button"
          accessibilityLabel={gt`Edit ${{ model: model.name }}`}
          onPress={() => onEdit(model.slug)}
        >
          {content}
        </Pressable>
      ) : (
        <View className="min-w-0 flex-1">{content}</View>
      )}
      <ControlPill
        variant="pill"
        label={gt`Remove`}
        accessibilityLabel={gt`Remove ${{ model: model.name }}`}
        disabled={props.disabled}
        onPress={props.onRemove}
      />
      {onEdit ? (
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={() => onEdit(model.slug)}
          style={{ minWidth: 24, minHeight: 44, alignItems: "center", justifyContent: "center" }}
        >
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </View>
  );
}

function LocalModels(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.localModels({ environmentId: props.environmentId, input: {} }),
  );
  const canStop = useAtomValue(
    serverEnvironment.stopLocalModel.permissionAtom(props.environmentId),
  );
  const stopModel = useAtomCommand(serverEnvironment.stopLocalModel, {
    reportFailure: false,
    reportDefect: false,
  });
  const [stopping, setStopping] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const models = (query.data?.models ?? NO_LOCAL_MODELS).filter(
    (model) => model.instanceId === props.instanceId,
  );
  if (models.length === 0) {
    return query.error ? (
      <SettingsSection title={gt`Local models`}>
        <SettingsError message={query.error} />
      </SettingsSection>
    ) : null;
  }
  const stop = async (model: LocalModel, stopServer: boolean) => {
    if (stopping !== null) return;
    setStopping(model.model);
    setError(null);
    const result = await stopModel({
      environmentId: props.environmentId,
      input: {
        instanceId: model.instanceId,
        model: model.model,
        ...(stopServer ? { stopServer } : {}),
      },
    });
    setStopping(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, messages) ?? failure.message)
          : gt`Could not stop the local model.`,
      );
    }
  };
  return (
    <SettingsSection
      title={gt`Local models`}
      footer={gt`Stopping a server T3 Code started also ends any other app's use of it.`}
    >
      {models.map((model) => {
        const runtime = model.runtime ?? "Ollama";
        return (
          <View key={model.model} className="border-b border-border-subtle">
            <ListRowLayout
              label={model.runtimeModel}
              description={[
                model.loaded ? gt`Loaded in ${{ runtime }}` : gt`Not loaded`,
                model.serverStartedByT3 ? gt`${{ runtime }} started by T3 Code` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            {canStop && (model.loaded || model.serverStartedByT3) ? (
              <View className="flex-row justify-end gap-2 px-4 pb-3">
                {model.loaded ? (
                  <ControlPill
                    variant="pill"
                    label={gt`Unload`}
                    accessibilityLabel={gt`Stop and unload ${{ model: model.runtimeModel }}`}
                    disabled={stopping !== null}
                    onPress={() => void stop(model, false)}
                  />
                ) : null}
                {model.serverStartedByT3 ? (
                  <ControlPill
                    variant="pill"
                    label={gt`Stop ${{ runtime }}`}
                    disabled={stopping !== null}
                    onPress={() => void stop(model, true)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
      <SettingsError message={error ?? query.error} />
    </SettingsSection>
  );
}

function ManagedInstall(props: {
  readonly name: string;
  readonly environmentLabel: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly disabled: boolean;
  readonly initialError: string | null;
}) {
  const gt = useGT();
  const target = { environmentId: props.environmentId, input: { instanceId: props.instanceId } };
  const install = useEnvironmentQuery(serverEnvironment.providerInstallState(target));
  const options = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderInstall, options);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderInstall, options);
  const remove = useAtomCommand(serverEnvironment.removeProviderInstallation, options);
  const canRemove = useAtomValue(
    serverEnvironment.removeProviderInstallation.permissionAtom(props.environmentId),
  );
  const { pending, error, run } = useSettingsAction(props.initialError);
  const [removing, setRemoving] = useState(false);
  const state = install.data;
  const active =
    state?.phase === "downloading" || state?.phase === "extracting" || state?.phase === "verifying";
  const installed = state?.installedVersion != null;
  const updateAvailable =
    installed &&
    state?.source !== "local" &&
    state?.version != null &&
    state.version !== state.installedVersion;
  const progress =
    state?.totalBytes && state.totalBytes > 0
      ? ` ${Math.round((state.downloadedBytes / state.totalBytes) * 100)}%`
      : "";
  const status = active
    ? state?.phase === "downloading"
      ? gt`Downloading${{ progress }}`
      : gt`Installing`
    : installed
      ? gt`Installed ${{ version: state?.installedVersion ?? "" }}`
      : (state?.message ?? gt`Not installed`);
  return (
    <SettingsSection title={gt`Installation`} footer={state?.executablePath ?? undefined}>
      <ListRowLayout
        label={
          state?.source === "local"
            ? props.name
            : gt`${{ provider: props.name }} managed by T3 Code`
        }
        description={status}
        accessory={
          active && state?.operationId ? (
            <ControlPill
              variant="pill"
              label={gt`Cancel`}
              disabled={props.disabled || pending}
              onPress={() =>
                void run(() =>
                  cancel({
                    environmentId: props.environmentId,
                    input: { instanceId: props.instanceId, operationId: state.operationId! },
                  }),
                )
              }
            />
          ) : !installed || updateAvailable ? (
            <ControlPill
              variant="primary"
              label={installed ? gt`Update` : gt`Install`}
              loading={pending && !removing}
              disabled={props.disabled || pending || !state || install.error !== null}
              onPress={() => void run(() => start(target))}
            />
          ) : null
        }
      />
      {state?.canRemove && canRemove && !active ? (
        <ListActionRow
          icon="trash"
          label={gt`Remove installation`}
          tone="danger"
          loading={removing}
          disabled={pending || props.disabled}
          onPress={() =>
            Dialog.alert(
              gt`Remove ${{ name: props.name }}?`,
              gt`Remove the downloaded runtime from ${{ environment: props.environmentLabel }}?`,
              [
                { text: gt`Cancel`, style: "cancel" },
                {
                  text: gt`Remove`,
                  style: "destructive",
                  onPress: () => {
                    setRemoving(true);
                    void run(() => remove(target)).finally(() => setRemoving(false));
                  },
                },
              ],
            )
          }
        />
      ) : null}
      <SettingsError message={error ?? install.error} />
    </SettingsSection>
  );
}
