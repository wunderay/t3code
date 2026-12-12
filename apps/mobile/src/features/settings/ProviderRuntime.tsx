import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import {
  deriveProviderSettingsFields,
  nextProviderConfigWithFieldValue,
  readProviderConfigBoolean,
  readSelectValue,
  type ProviderSettingsFieldModel,
} from "@t3tools/client-runtime/provider-settings-fields";
import {
  configuredSecretSources,
  secretRequestReference,
} from "@t3tools/client-runtime/secret-request";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import {
  isSecretReference,
  ProviderInstanceEnvironmentVariableName,
  type ProviderInstanceConfig,
  type SecretProviderId,
  type SecretReference,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { uuidv4 } from "../../lib/uuid";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { SettingsTextInput, SettingsError } from "./ProviderSettingsPage";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SecretReferenceCheck } from "./components/SecretReferenceCheck";
import type { SettingsTarget } from "./settings-environment-filter";

interface DriverProps {
  readonly environment: SettingsTarget;
  readonly instance: ProviderInstanceConfig;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly save: (instance: ProviderInstanceConfig) => Promise<boolean>;
}

export function ProviderRuntime(props: DriverProps) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const { instance, environment, disabled } = props;
  const driver = getProviderClient(instance.driver);
  if (!driver) return null;
  const config =
    instance.config && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>)
      : {};
  const managedCodex = instance.driver === "codex" && config.setupMode === "managed";
  const policy = environment.serverConfig.managedPolicy;
  const locks = policy?.limits?.providers?.lockedInstanceFields?.[instance.driver] ?? [];
  const managed = gt`Managed by ${{ organization: policy?.organization }}.`;
  const fields = deriveProviderSettingsFields(driver, config, m).filter(
    (field) => !managedCodex || field.key !== "credential",
  );
  const definitions = driver.environmentFields ?? [];
  const variables = instance.environment ?? [];
  const generic = variables.filter(
    (variable) => !definitions.some((field) => field.name === variable.name),
  );
  const envFields = [
    ...(managedCodex
      ? []
      : definitions.map((field) => ({
          name: field.name,
          label: m(field.label),
          description: field.description ? m(field.description) : field.name,
          sensitive: field.sensitive ?? true,
          placeholder: field.placeholder,
        }))),
    ...generic.map((variable) => ({
      name: variable.name,
      label: variable.name,
      sensitive: variable.sensitive,
      description: undefined,
      placeholder: undefined,
    })),
  ];
  const save = async (next: ProviderInstanceConfig) => {
    const success = await props.save(next);
    if (success) setEditing(null);
    return success;
  };
  const saveConfig = (next: Record<string, unknown> | undefined) => {
    const { config: _config, ...rest } = instance;
    return save(next === undefined ? rest : { ...rest, config: next });
  };
  const setVariable = (
    name: string,
    value: string | SecretReference | null,
    sensitive: boolean,
  ) => {
    const { environment: _environment, ...rest } = instance;
    const next = variables.filter((variable) => variable.name !== name);
    if (value !== null)
      next.push({ name, value, sensitive: sensitive || typeof value !== "string" });
    return save(next.length ? { ...rest, environment: next } : rest);
  };
  const title = gt`Runtime`;
  if (!open)
    return (
      <SettingsSection>
        <ListActionRow label={title} detail={driver.label} onPress={() => setOpen(true)} />
      </SettingsSection>
    );
  return (
    <>
      <SettingsSection title={title}>
        {fields.map((field) => {
          const locked = locks.includes("config." + field.key);
          const label = field.label;
          const description = locked ? managed : field.description;
          const blocked = disabled || locked;
          const update = (value: string | boolean | SecretReference) =>
            saveConfig(nextProviderConfigWithFieldValue(config, field, value));
          const stored = config[field.key];
          if (field.control === "switch")
            return (
              <SettingsSwitchRow
                key={field.key}
                label={label}
                {...(description ? { subtitle: description } : {})}
                value={readProviderConfigBoolean(config, field.key, field.defaultBooleanValue)}
                disabled={blocked}
                onValueChange={(value) => void update(value)}
              />
            );
          if (field.control === "select") {
            const current = readSelectValue(config, field.key, field.options);
            return (
              <View className="gap-2 px-4 py-3" key={field.key}>
                <Text className="font-t3-medium text-foreground">{label}</Text>
                {description ? (
                  <Text className="text-sm text-foreground-muted">{description}</Text>
                ) : null}
                <View className="flex-row flex-wrap gap-2">
                  {field.options?.map((option, i) => (
                    <Chip
                      key={option.value}
                      selected={current === option.value}
                      disabled={blocked}
                      label={option.label}
                      onPress={() => void update(i === 0 ? "" : option.value)}
                    />
                  ))}
                </View>
              </View>
            );
          }
          const id = "config." + field.key;
          return (
            <RuntimeValue
              key={id}
              environment={environment}
              field={field}
              stored={stored}
              disabled={blocked}
              managed={locked ? managed : null}
              active={editing === id}
              edit={(on) => setEditing(on ? id : null)}
              commit={(value) => update(value ?? "")}
            />
          );
        })}
        {instance.driver === "acpRegistry" && config.source === "local" ? (
          <ArgumentsEditor
            value={config.commandArgs}
            disabled={disabled || locks.includes("config.commandArgs")}
            onSave={(args) => saveConfig({ ...config, commandArgs: args })}
          />
        ) : null}
        {editing?.startsWith("environment.") ? null : <SettingsError message={props.error} />}
      </SettingsSection>
      <SettingsSection title={gt`Environment`}>
        {envFields.map((field) => {
          const id = "environment." + field.name;
          const variable = variables.find((v) => v.name === field.name);
          const locked = locks.includes("environment") || locks.includes(id);
          const sensitive =
            field.sensitive || variable?.valueRedacted === true || variable?.sensitive === true;
          return (
            <RuntimeValue
              key={id}
              environment={environment}
              field={{
                key: field.name,
                label: field.label,
                description: field.description,
                placeholder: field.placeholder,
                control: sensitive ? "password" : "text",
                clearWhenEmpty: "omit",
                secret: sensitive,
                acceptsSecretReference: sensitive,
              }}
              stored={variable?.value}
              disabled={disabled || locked}
              managed={locked ? managed : null}
              active={editing === id}
              edit={(on) => setEditing(on ? id : null)}
              commit={(value) => setVariable(field.name, value, sensitive)}
            />
          );
        })}
        {editing === "environment." ? (
          <NewVariable
            disabled={disabled || locks.includes("environment")}
            unavailable={(name) =>
              [...variables, ...definitions].some((v) => v.name === name) ||
              locks.includes("environment." + name)
            }
            cancel={() => setEditing(null)}
            save={setVariable}
            environment={environment}
          />
        ) : (
          <ListActionRow
            label={gt`Add variable`}
            disabled={disabled || locks.includes("environment")}
            onPress={() => setEditing("environment.")}
          />
        )}
        {editing?.startsWith("environment.") ? <SettingsError message={props.error} /> : null}
        <ListActionRow
          label={gt`Close`}
          disabled={disabled}
          onPress={() => {
            setOpen(false);
            setEditing(null);
          }}
        />
      </SettingsSection>
    </>
  );
}

function RuntimeValue(props: {
  readonly environment: SettingsTarget;
  readonly field: ProviderSettingsFieldModel;
  readonly stored: unknown;
  readonly disabled: boolean;
  readonly managed: string | null;
  readonly active: boolean;
  readonly edit: (on: boolean) => void;
  readonly commit: (value: string | SecretReference | null) => Promise<unknown>;
}) {
  const gt = useGT();
  const { field, stored } = props;
  const description = props.managed ?? field.description;
  const configured = stored !== undefined;
  const detail = field.secret
    ? configured
      ? gt`Saved`
      : undefined
    : typeof stored === "string"
      ? stored
      : undefined;
  if (!props.active)
    return (
      <ListActionRow
        label={field.label}
        {...(description ? { description } : {})}
        {...(detail ? { detail } : {})}
        disabled={props.disabled}
        onPress={() => props.edit(true)}
      />
    );
  return <ValueEditor {...props} cancel={() => props.edit(false)} />;
}
function ValueEditor(props: {
  readonly environment: SettingsTarget;
  readonly field: ProviderSettingsFieldModel;
  readonly stored: unknown;
  readonly disabled: boolean;
  readonly cancel: () => void;
  readonly blockSave?: boolean;
  readonly commit: (value: string | SecretReference | null) => Promise<unknown>;
}) {
  const { field, stored, disabled, environment } = props;
  const gt = useGT();
  const m = useMessages();
  const cfg = environment.serverConfig;
  const sources =
    field.acceptsSecretReference && hasFeatureFlag(cfg, "secretProviders") && cfg.secretReferences
      ? configuredSecretSources(cfg.settings.secretProviders, m)
      : [];
  const original =
    isSecretReference(stored) && sources.some((source) => source.id === stored.provider)
      ? stored
      : null;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(original?.provider ?? null);
  const [text, setText] = useState(
    original?.reference ?? (!field.secret && typeof stored === "string" ? stored : ""),
  );
  const source = sources.find((item) => item.id === sourceId);
  const literal = sourceId === null;
  const reference = source ? secretRequestReference(source, text) : undefined;
  const invalid = literal
    ? (field.secret && !text.trim()) ||
      (field.accepts?.(text) === false && !(field.clearWhenEmpty === "omit" && !text.trim()))
    : !reference;
  const submit = () => {
    if (!disabled && !invalid && !props.blockSave) void props.commit(reference ?? text);
  };
  return (
    <View className="gap-2 px-4 py-3">
      <Text className="font-t3-medium text-foreground">{field.label}</Text>
      {field.description ? (
        <Text className="text-sm text-foreground-muted">{field.description}</Text>
      ) : null}
      {sources.length ? (
        <View className="flex-row flex-wrap gap-2">
          <Chip
            label={gt({ context: "enter the secret value directly" })`Value`}
            selected={literal}
            disabled={disabled}
            onPress={() => {
              setSourceId(null);
              setText("");
            }}
          />
          {sources.map((item) => (
            <Chip
              key={item.id}
              label={item.label}
              selected={sourceId === item.id}
              disabled={disabled}
              onPress={() => {
                setSourceId(item.id);
                setText("");
              }}
            />
          ))}
        </View>
      ) : null}
      {field.secret ? (
        <SecretTextInput
          key={sourceId ?? "literal"}
          accessibilityLabel={field.label}
          placeholder={
            source?.referencePlaceholder ??
            (stored !== undefined
              ? gt`Saved. Enter a new value to replace it`
              : (field.placeholder ?? field.label))
          }
          value={text}
          onChangeText={setText}
          onSubmitEditing={submit}
          editable={!disabled}
          secret={literal}
        />
      ) : (
        <SettingsTextInput
          accessibilityLabel={field.label}
          placeholder={field.placeholder ?? field.label}
          value={text}
          onChangeText={setText}
          editable={!disabled}
          multiline={field.control === "textarea"}
        />
      )}
      {reference ? (
        <SecretReferenceCheck
          environmentId={environment.environmentId}
          secret={reference}
          disabled={disabled}
        />
      ) : null}
      {invalid && text ? <SettingsError message={gt`Invalid value`} /> : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        {stored !== undefined && (field.secret || !field.accepts) ? (
          <ControlPill
            variant="pill"
            disabled={disabled}
            label={gt`Remove`}
            onPress={() =>
              Dialog.alert(gt`Remove ${{ name: field.label }}?`, undefined, [
                { text: gt`Cancel`, style: "cancel" },
                { text: gt`Remove`, style: "destructive", onPress: () => void props.commit(null) },
              ])
            }
          />
        ) : null}
        <ControlPill variant="pill" disabled={disabled} label={gt`Cancel`} onPress={props.cancel} />
        <ControlPill
          variant="primary"
          disabled={disabled || invalid || !!props.blockSave}
          label={gt`Save`}
          onPress={submit}
        />
      </View>
    </View>
  );
}

const validName = Schema.is(ProviderInstanceEnvironmentVariableName);
function NewVariable(props: {
  readonly environment: SettingsTarget;
  readonly disabled: boolean;
  readonly cancel: () => void;
  readonly unavailable: (name: string) => boolean;
  readonly save: (
    name: string,
    value: string | SecretReference,
    sensitive: boolean,
  ) => Promise<unknown>;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState(true);
  const key = name.trim();
  const invalid = !validName(key) || props.unavailable(key);
  return (
    <View className="gap-2">
      <View className="px-4 pt-3">
        <SettingsTextInput
          accessibilityLabel={gt`Variable name`}
          placeholder={gt`Variable name`}
          value={name}
          onChangeText={setName}
          editable={!props.disabled}
        />
      </View>
      {invalid && key ? <SettingsError message={gt`Invalid or duplicate variable name`} /> : null}
      <SettingsSwitchRow
        label={gt`Sensitive`}
        value={secret}
        disabled={props.disabled}
        onValueChange={setSecret}
      />
      <ValueEditor
        key={String(secret)}
        environment={props.environment}
        field={{
          key,
          label: gt`Value`,
          secret,
          acceptsSecretReference: secret,
          control: secret ? "password" : "text",
          clearWhenEmpty: "persist",
        }}
        stored={undefined}
        disabled={props.disabled}
        blockSave={invalid}
        cancel={props.cancel}
        commit={async (value) => {
          if (value !== null && !invalid) await props.save(key, value, secret);
        }}
      />
    </View>
  );
}

function ArgumentsEditor(props: {
  readonly value: unknown;
  readonly disabled: boolean;
  readonly onSave: (args: string[]) => Promise<boolean>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<AcpArgument[] | null>(null);
  const args =
    draft ??
    (Array.isArray(props.value)
      ? props.value
          .filter((arg): arg is string => typeof arg === "string")
          .map((value, i) => ({ id: "saved:" + i, value }))
      : []);
  return (
    <View className="gap-2 px-4 py-3">
      <AcpArgumentFields args={args} disabled={props.disabled} onChange={setDraft} />
      <View className="flex-row flex-wrap justify-end gap-2">
        {draft ? (
          <>
            <ControlPill
              label={gt`Cancel`}
              variant="pill"
              disabled={props.disabled}
              onPress={() => setDraft(null)}
            />
            <ControlPill
              label={gt`Save`}
              variant="primary"
              disabled={props.disabled}
              onPress={() =>
                void props.onSave(args.map((arg) => arg.value)).then((success) => {
                  if (success) setDraft(null);
                })
              }
            />
          </>
        ) : null}
      </View>
    </View>
  );
}

export type AcpArgument = { id: string; value: string };

export function AcpArgumentFields(props: {
  readonly args: AcpArgument[];
  readonly disabled: boolean;
  readonly onChange: (args: AcpArgument[]) => void;
}) {
  const gt = useGT();
  const { args, onChange } = props;
  return (
    <>
      <Text className="text-foreground">{gt`Arguments`}</Text>
      <Text className="text-sm text-foreground-muted">{gt`One literal argument per row, in launch order.`}</Text>
      {args.map((arg) => (
        <View key={arg.id} className="flex-row items-center gap-2">
          <View className="flex-1">
            <SettingsTextInput
              accessibilityLabel={gt`Arguments`}
              value={arg.value}
              editable={!props.disabled}
              onChangeText={(value) =>
                onChange(args.map((item) => (item === arg ? { ...item, value } : item)))
              }
            />
          </View>
          <ControlPill
            icon="xmark"
            accessibilityLabel={gt`Remove`}
            disabled={props.disabled}
            onPress={() => onChange(args.filter((item) => item !== arg))}
          />
        </View>
      ))}
      <View className="flex-row flex-wrap justify-end gap-2">
        <ControlPill
          label={gt`Add argument`}
          variant="pill"
          disabled={props.disabled}
          onPress={() => onChange([...args, { id: uuidv4(), value: "" }])}
        />
      </View>
    </>
  );
}
