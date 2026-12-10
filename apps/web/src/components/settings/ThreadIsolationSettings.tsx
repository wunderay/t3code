import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  isManagedSettingPath,
  type ServerSettingsPatch,
  type ThreadIsolationBackendChoice,
  type ThreadIsolationPolicy,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useNativeFolderPicker } from "../../hooks/useNativeFolderPicker";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  BACKEND_CHOICES,
  ChoiceSelect,
  isFolderField,
  LIST_FIELDS,
  ListEditor,
  NETWORK_CHOICES,
  SANDBOX_CHOICES,
  threadIsolationStatusText,
  UNISOLATED_CHOICES,
  unisolatedChoice,
  useLatestEdit,
} from "./ThreadIsolationPolicyFields";

export function ThreadIsolationSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // What isolated threads may reach and receive is the owner's: providers authority too.
  const canWrite = useEnvironmentScope(environmentId, AuthProvidersManageScope) && canWriteSettings;
  return (
    <SettingsSection id="isolation" title={gt`Thread isolation`}>
      <ThreadIsolationRow
        environmentId={environmentId}
        enabled={settings.threadIsolation}
        backend={settings.threadIsolationPolicy.backend}
        canWrite={canWrite}
        onChange={updateSettings}
      />
      {settings.threadIsolation ? (
        <ThreadIsolationPolicyRows
          environmentId={environmentId}
          policy={settings.threadIsolationPolicy}
          canWrite={canWrite}
          onChange={(threadIsolationPolicy, options) =>
            updateSettings({ threadIsolationPolicy }, options)
          }
        />
      ) : null}
    </SettingsSection>
  );
}

function ThreadIsolationRow({
  environmentId,
  enabled,
  backend,
  canWrite,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly backend: ThreadIsolationBackendChoice;
  readonly canWrite: boolean;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const config = useServerConfigs().get(environmentId);
  const status = config?.threadIsolation;
  const isolationLocked = isManagedSettingPath(config?.managedPolicy, "threadIsolation");
  const backendLocked = isManagedSettingPath(
    config?.managedPolicy,
    "threadIsolationPolicy.backend",
  );
  const canOptOut = !isolationLocked;
  const choices = (canOptOut || !enabled ? SANDBOX_CHOICES : BACKEND_CHOICES).filter(
    (choice) => !backendLocked || choice.value === "none" || choice.value === backend,
  );
  const unavailable = (["srt", "docker"] as const).flatMap((backend) => {
    const reason = status?.[backend].unavailable;
    return reason === undefined
      ? []
      : [(backend === "srt" ? "srt" : "Docker") + ": " + reason + "."];
  });
  return (
    <SettingsRow
      {...searchableSetting("thread-isolation")}
      description={gt`Sandbox each thread's agent with srt, or Docker where srt cannot run. A provider or machine that cannot be sandboxed starts without it; the status says which. Applies to new sessions.`}
      status={
        enabled ? (
          <>
            {threadIsolationStatusText(status, m)}
            {unavailable.length > 0 ? (
              <> {gt`Cannot run here: ${{ reasons: unavailable.join(" ") }}`}</>
            ) : null}
            {status?.canSetUp ? (
              <>
                {" "}
                <ThreadIsolationMachineButton environmentId={environmentId} action="setUp" />
              </>
            ) : null}
            {status?.canRemove ? (
              <>
                {" "}
                <ThreadIsolationMachineButton environmentId={environmentId} action="remove" />
              </>
            ) : null}
          </>
        ) : undefined
      }
      resetAction={
        canOptOut && enabled !== DEFAULT_UNIFIED_SETTINGS.threadIsolation ? (
          <span inert={!canWrite} className={!canWrite ? "opacity-50" : undefined}>
            <SettingResetButton
              ariaLabel={gt`Reset thread isolation to default`}
              onClick={() =>
                onChange({ threadIsolation: DEFAULT_UNIFIED_SETTINGS.threadIsolation })
              }
            />
          </span>
        ) : null
      }
      control={
        <ChoiceSelect
          choices={choices}
          value={enabled ? backend : "none"}
          disabled={!canWrite || (isolationLocked && (!enabled || backendLocked))}
          label={gt`Sandbox`}
          onChange={(choice) => {
            if (choice === null) return;
            onChange(
              choice === "none"
                ? { threadIsolation: false }
                : {
                    ...(enabled ? {} : { threadIsolation: true }),
                    ...(choice === backend ? {} : { threadIsolationPolicy: { backend: choice } }),
                  },
            );
          }}
        />
      }
    />
  );
}

const MACHINE_ACTIONS = {
  setUp: {
    label: msg({ context: "button, sets up the sandbox runtime" })`Set up`,
    undone: msg("srt was not set up"),
    failed: msg("Could not set up srt"),
  },
  remove: {
    label: msg({ context: "button, removes the sandbox runtime" })`Remove`,
    undone: msg("srt was not removed"),
    failed: msg("Could not remove srt"),
  },
} as const;

/**
 * srt's one-time setup on the environment's machine, or its removal: each asks there for an
 * administrator.
 */
function ThreadIsolationMachineButton({
  environmentId,
  action,
}: {
  readonly environmentId: EnvironmentId;
  readonly action: keyof typeof MACHINE_ACTIONS;
}) {
  const command =
    action === "setUp"
      ? serverEnvironment.setUpThreadIsolation
      : serverEnvironment.removeThreadIsolation;
  const gt = useGT();
  const m = useMessages();
  const runCommand = useAtomCommand(command);
  const allowed = useAtomValue(command.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const text = MACHINE_ACTIONS[action];
  const run = async () => {
    setPending(true);
    const result = await runCommand({ environmentId, input: {} }).finally(() => setPending(false));
    if (result._tag === "Success") {
      if (result.value.outcome === "cancelled") {
        toastManager.add({
          type: "warning",
          title: m(text.undone),
          description: gt`The administrator prompt was dismissed. Nothing changed.`,
        });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: m(text.failed),
        description: String(squashAtomCommandFailure(result)),
      });
    }
  };
  return (
    <Button size="xs" variant="outline" disabled={!allowed || pending} onClick={() => void run()}>
      {pending ? gt`Waiting for the administrator prompt…` : m(text.label)}
    </Button>
  );
}

/** What every isolated thread may reach and receive, unless a thread has its own choice. */
function ThreadIsolationPolicyRows({
  environmentId,
  policy,
  canWrite,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly policy: ThreadIsolationPolicy;
  readonly canWrite: boolean;
  readonly onChange: (
    patch: Partial<ThreadIsolationPolicy>,
    options: { readonly onFailed: () => void; readonly onSaved?: () => void },
  ) => void;
}) {
  // Each change applies to the policy as the last one left it, until the server confirms it;
  // only the fields it changed are written, so another client's change to others stays.
  const { value: shown, edit } = useLatestEdit(policy, (next, previous, options) =>
    onChange(
      Object.fromEntries(
        Object.entries(next).filter(
          ([field, value]) => !Equal.equals(value, previous[field as keyof ThreadIsolationPolicy]),
        ),
      ),
      options,
    ),
  );
  const gt = useGT();
  const m = useMessages();
  const config = useServerConfigs().get(environmentId);
  const browseFolder = useNativeFolderPicker(environmentId);
  return (
    <>
      <SettingsRow
        title={gt`Threads that cannot be sandboxed`}
        description={gt`Start them without isolation, marked on the thread with the reason, or refuse them with the reason. Threads can override it.`}
        control={
          <ChoiceSelect
            choices={UNISOLATED_CHOICES}
            value={unisolatedChoice(shown.refuseUnisolated)}
            disabled={!canWrite}
            label={gt`Threads that cannot be sandboxed`}
            onChange={(choice) => {
              if (choice !== null)
                edit((current) => ({ ...current, refuseUnisolated: choice === "refuse" }));
            }}
          />
        }
      />
      {/* The bridge applies only the defaults: the choices stay visible so they can be reset. */}
      {config?.threadIsolation?.bridge ? (
        <SettingsRow
          title={gt`Network, variables and folders`}
          description={gt`The Windows bridge prepared before srt applies only the defaults below: any other choice stops Claude and Codex threads until it is reset, or until srt is set up.`}
        />
      ) : null}
      <SettingsRow
        title={gt`Network access`}
        description={gt`What isolated threads may reach. Common hosts: the provider, GitHub, PyPI, npm. Any host: every host and port, local network and cloud metadata included, never this machine. Threads can override it.`}
        control={
          <ChoiceSelect
            choices={NETWORK_CHOICES}
            value={shown.network}
            disabled={!canWrite}
            label={gt`Network access`}
            onChange={(network) => {
              if (network !== null) edit((current) => ({ ...current, network }));
            }}
          />
        }
      />
      {LIST_FIELDS.map((field) => (
        <SettingsRow
          key={field.key}
          title={m(field.title)}
          description={m(field.description)}
          control={
            <ListEditor
              listKey={field.key}
              entries={shown[field.key]}
              placeholder={field.placeholder}
              disabled={!canWrite}
              label={m(field.title)}
              onBrowse={isFolderField(field.key) ? browseFolder : undefined}
              onChange={(update, options) =>
                edit(
                  (current) => ({ ...current, [field.key]: update(current[field.key]) ?? [] }),
                  options,
                )
              }
            />
          }
        />
      ))}
    </>
  );
}
