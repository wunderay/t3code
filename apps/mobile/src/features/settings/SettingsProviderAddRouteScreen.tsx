import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  ACP_REGISTRY_MAX_AGENTS,
  ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH,
  isManagedDriverAllowed,
  ProviderDriverKind,
  ProviderInstanceId,
  type AcpRegistrySearchAgent,
  type EnvironmentId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AcpArgumentFields, type AcpArgument } from "./ProviderRuntime";
import { useProviderInstanceMutation } from "./ClaudeAccounts";
import { SettingsSection } from "./components/SettingsSection";
import {
  ProviderSettingsPage,
  SettingsError,
  SettingsTextInput,
  useProviderEnvironment,
} from "./ProviderSettingsPage";
import {
  isAcpRegistryAgentAdded,
  newAcpRegistryInstance,
  newProviderInstance,
} from "./provider-instance-settings";

const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");
const CODEX_DRIVER = ProviderDriverKind.make("codex");

export function SettingsProviderAddRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const { environmentId } = route.params;
  const { environment, canManage } = useProviderEnvironment(environmentId);
  const mutation = useProviderInstanceMutation({ environmentId });
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const [choice, setChoice] = useState<
    ProviderDriverKind | "managedCodex" | "localAcp" | "manualAcp" | null
  >(null);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [args, setArgs] = useState<AcpArgument[]>([]);
  const [errorAt, setErrorAt] = useState<"builtIn" | "acp" | "manual">("builtIn");
  if (!environment) return <ProviderSettingsPage title={gt`Add provider`} connected={false} />;
  const policy = environment.serverConfig.managedPolicy;
  const instances = environment.serverConfig.settings.providerInstances;
  const disabled = !canManage || mutation.pending;
  const managedCodexAllowed =
    isManagedDriverAllowed(policy, CODEX_DRIVER) &&
    !policy?.limits?.providers?.lockedInstanceFields?.[CODEX_DRIVER]?.includes("config.setupMode");
  const drivers = providerClients.definitions.filter(
    (definition) =>
      definition.driverKind !== ACP_REGISTRY_DRIVER &&
      isManagedDriverAllowed(policy, definition.driverKind),
  );
  const open = (instanceId: ProviderInstanceId, installError?: string) =>
    navigation.dispatch(
      StackActions.replace("SettingsProviderInstance", {
        environmentId,
        instanceId,
        ...(installError ? { installError } : {}),
      }),
    );
  const create = async (
    at: typeof errorAt,
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => {
    setErrorAt(at);
    const created = await mutation.run({ operation: "create", instanceId, instance });
    if (created) open(instanceId);
    return created;
  };
  const createManagedCodex = async () => {
    const instanceId = ProviderInstanceId.make(`codex_${uuidv4()}`);
    setErrorAt("builtIn");
    const created = await mutation.run({
      operation: "create",
      instanceId,
      instance: {
        driver: CODEX_DRIVER,
        enabled: true,
        ...(name.trim() ? { displayName: name.trim() } : {}),
        config: { enabled: true, setupMode: "managed" },
      },
    });
    if (!created) return;
    const started = await startInstall({ environmentId, input: { instanceId } });
    if (started._tag === "Failure" && !isAtomCommandInterrupted(started)) {
      const failure = squashAtomCommandFailure(started);
      open(
        instanceId,
        failure instanceof Error
          ? (errorDisplayMessage(failure, messages) ?? failure.message)
          : gt`Could not start the Codex install.`,
      );
      return;
    }
    open(instanceId);
  };
  const acpAllowed = isManagedDriverAllowed(policy, ACP_REGISTRY_DRIVER);
  const locks = policy?.limits?.providers?.lockedInstanceFields?.[ACP_REGISTRY_DRIVER] ?? [];
  const local = choice === "localAcp";
  const manual = local || choice === "manualAcp";
  const canAddLocal = !locks.includes("config.source") && !locks.includes("config.commandPath");
  const canAddById = !locks.includes("config.agentId");
  const canSetArgs = !locks.includes("config.commandArgs");
  const chooseAcp = (mode: "localAcp" | "manualAcp") => {
    if (mode === choice) return;
    setChoice(mode);
    setName("");
    setTarget("");
    setArgs([]);
  };
  const createManualAcp = () => {
    const value = target.trim();
    if (!value) return;
    const next = newAcpRegistryInstance(
      local
        ? {
            name: name.trim() || gt`Local command`,
            commandPath: value,
            commandArgs: canSetArgs ? args.map((arg) => arg.value) : [],
          }
        : { id: value, name: name.trim() || value, icon: null },
      instances,
    );
    void create("manual", next.instanceId, next.instance);
  };
  const form = (onAdd: () => void) => (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <SettingsTextInput
        accessibilityLabel={gt`Name (optional)`}
        placeholder={gt`Name (optional)`}
        autoCapitalize="sentences"
        editable={!disabled}
        value={name}
        onChangeText={setName}
      />
      {manual && (
        <>
          <SettingsTextInput
            accessibilityLabel={local ? gt`Executable` : gt`Registry agent ID`}
            placeholder={local ? gt`Executable` : gt`Registry agent ID`}
            value={target}
            editable={!disabled}
            onChangeText={setTarget}
          />
          {local && canSetArgs && (
            <AcpArgumentFields args={args} disabled={disabled} onChange={setArgs} />
          )}
        </>
      )}
      <View className="flex-row justify-end gap-2">
        <ControlPill
          variant="pill"
          label={gt`Cancel`}
          disabled={mutation.pending}
          onPress={() => setChoice(null)}
        />
        <ControlPill
          variant="primary"
          label={gt`Add`}
          disabled={disabled || (manual && !target.trim())}
          onPress={onAdd}
        />
      </View>
    </View>
  );
  return (
    <ProviderSettingsPage title={gt`Add provider`} connected>
      <SettingsSection
        title={gt`Built-in`}
        footer={gt`Sign in to a new provider from its row in Providers.`}
      >
        {managedCodexAllowed ? (
          <View>
            <ListActionRow
              leading={<ProviderIcon provider="codex" size={Platform.OS === "android" ? 20 : 18} />}
              label={gt`Codex, installed by T3 Code`}
              description={gt`T3 Code downloads and updates its own Codex on ${{ environment: environment.label }}, then you sign in with ChatGPT.`}
              disabled={disabled}
              onPress={() => {
                setName("");
                setChoice("managedCodex");
              }}
            />
            {choice === "managedCodex" ? form(() => void createManagedCodex()) : null}
          </View>
        ) : null}
        {drivers.map((definition) => (
          <View key={definition.driverKind}>
            <ListActionRow
              leading={
                <ProviderIcon
                  provider={definition.driverKind}
                  size={Platform.OS === "android" ? 20 : 18}
                />
              }
              label={definition.label}
              disabled={disabled}
              onPress={() => {
                setName("");
                setChoice(definition.driverKind);
              }}
            />
            {choice === definition.driverKind
              ? form(() => {
                  const next = newProviderInstance({
                    driver: definition.driverKind,
                    driverLabel: definition.label,
                    name,
                    instances,
                  });
                  void create("builtIn", next.instanceId, next.instance);
                })
              : null}
          </View>
        ))}
        <SettingsError message={errorAt === "builtIn" ? mutation.error : null} />
      </SettingsSection>
      {acpAllowed && (canAddLocal || canAddById) && (
        <SettingsSection title={environment.label}>
          {canAddLocal && (
            <>
              <ListActionRow
                label={gt`Local command`}
                description={gt`Executable name or path on this environment.`}
                disabled={disabled}
                onPress={() => chooseAcp("localAcp")}
              />
              {local && form(createManualAcp)}
            </>
          )}
          {canAddById && (
            <>
              <ListActionRow
                label={gt`Registry agent ID`}
                disabled={disabled}
                onPress={() => chooseAcp("manualAcp")}
              />
              {choice === "manualAcp" && form(createManualAcp)}
            </>
          )}
          {manual && errorAt === "manual" && <SettingsError message={mutation.error} />}
        </SettingsSection>
      )}
      {acpAllowed ? (
        <AcpRegistrySearch
          environmentId={environmentId}
          instances={instances}
          disabled={disabled}
          addError={errorAt === "acp" ? mutation.error : null}
          onAdd={(agent) => {
            const next = newAcpRegistryInstance(agent, instances);
            return create("acp", next.instanceId, next.instance);
          }}
        />
      ) : null}
    </ProviderSettingsPage>
  );
}

function AcpRegistrySearch(props: {
  readonly environmentId: EnvironmentId;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly disabled: boolean;
  readonly addError: string | null;
  readonly onAdd: (agent: AcpRegistrySearchAgent) => Promise<boolean>;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [preparing, setPreparing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = useEnvironmentQuery(
    serverEnvironment.searchAcpRegistry({
      environmentId: props.environmentId,
      input: query ? { query } : { query: "", limit: ACP_REGISTRY_MAX_AGENTS },
    }),
  );
  const prepare = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
    reportDefect: false,
  });
  const add = async (agent: AcpRegistrySearchAgent) => {
    if (preparing !== null) return;
    setPreparing(agent.id);
    setError(null);
    const result = await prepare({
      environmentId: props.environmentId,
      input: { agentId: agent.id },
    });
    if (result._tag === "Success") {
      await props.onAdd({ ...agent, id: result.value.agentId });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error && failure.message.trim()
          ? failure.message
          : gt`The ACP could not be prepared.`,
      );
    }
    setPreparing(null);
  };
  const agents = search.data?.agents ?? [];
  return (
    <SettingsSection
      title={gt`ACP Registry`}
      footer={gt`Agents that speak the Agent Client Protocol. T3 Code installs the one you add on the environment.`}
    >
      <View className="flex-row items-center gap-2 px-4 py-3">
        <View className="min-w-0 flex-1">
          <SettingsTextInput
            accessibilityLabel={gt`Search the ACP Registry`}
            placeholder={gt`Search the ACP Registry`}
            returnKeyType="search"
            maxLength={ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH}
            value={text}
            onChangeText={setText}
            onSubmitEditing={() => {
              if (text.trim() === query) search.refresh();
              setQuery(text.trim());
            }}
          />
        </View>
        {search.isPending ? <AppActivityIndicator colorClassName="accent-icon" /> : null}
      </View>
      {agents.map((agent) => {
        const added = isAcpRegistryAgentAdded(props.instances, agent.id);
        return (
          <ListRowLayout
            key={agent.id}
            label={agent.name}
            description={[agent.version, agent.description].filter(Boolean).join(" · ")}
            accessory={
              preparing === agent.id ? (
                <AppActivityIndicator colorClassName="accent-icon" />
              ) : (
                <ControlPill
                  variant={added ? "pill" : "primary"}
                  label={added ? gt`Added` : gt`Add`}
                  accessibilityLabel={
                    added ? gt`${{ agent: agent.name }} is added` : gt`Add ${{ agent: agent.name }}`
                  }
                  disabled={added || props.disabled || preparing !== null}
                  onPress={() => void add(agent)}
                />
              )
            }
          />
        );
      })}
      {search.isSuccess && agents.length === 0 ? (
        <Text className="px-4 py-3 text-foreground-muted">{gt`No agents match this search.`}</Text>
      ) : null}
      <SettingsError message={error ?? props.addError ?? search.error} />
    </SettingsSection>
  );
}
