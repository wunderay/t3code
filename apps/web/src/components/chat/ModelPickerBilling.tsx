import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { readProviderConfigString } from "@t3tools/client-runtime/provider-settings-form";
import { T, useGT } from "gt-react";
import { ListOrderedIcon } from "lucide-react";
import { useState } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { type ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

interface AccountSelection {
  provider: ProviderInstanceEntry;
  canSelect: (account: ProviderInstanceEntry) => boolean;
  onSelect: (account: ProviderInstanceEntry) => void;
}

const billing = (instance: ProviderInstanceConfig) =>
  readProviderConfigString(instance.config, "credential") === "apiKey" ? "apiKey" : "subscription";

export function ModelPickerBilling({
  environmentId,
  provider,
  onOpenPriority,
  ...props
}: Omit<AccountSelection, "provider"> & {
  environmentId: EnvironmentId;
  provider: ProviderInstanceEntry | undefined;
  onOpenPriority: () => void;
}) {
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { providerInstances: instances, billingPriority } = useEnvironmentSettings(environmentId);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  if (!canManage) return null;
  const enabled = billingPriority?.enabled === true;
  return (
    <div className="max-h-32 shrink-0 overflow-y-auto border-b border-border/70 empty:hidden">
      {canWrite && (
        <div className="grid p-1">
          <Button
            variant={enabled ? "secondary" : "ghost"}
            size="sm-touch"
            aria-haspopup="dialog"
            onClick={onOpenPriority}
          >
            <ListOrderedIcon />
            <T>Billing priority</T>
            <span className="text-xs text-muted-foreground">
              {enabled ? <T>On</T> : <T>Off</T>}
            </span>
          </Button>
        </div>
      )}
      {!enabled && instances && provider?.driverKind === "codex" && (
        <CodexBillingOptions
          {...props}
          provider={provider}
          instances={instances}
          onSave={async (instanceId, instance) => {
            const result = await persist({ operation: "upsert", instanceId, instance });
            const saved =
              result._tag === "Success" ? result.value.providerInstances?.[instanceId] : undefined;
            return Boolean(saved && billing(saved) === billing(instance));
          }}
        />
      )}
    </div>
  );
}

export function CodexBillingOptions({
  provider,
  canSelect,
  onSelect,
  instances,
  onSave,
}: AccountSelection & {
  instances: Readonly<Record<string, ProviderInstanceConfig>>;
  onSave: (id: ProviderInstanceId, instance: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const gt = useGT();
  const [saving, setSaving] = useState(false);
  const rows = (provider.balancedAccounts ?? [provider]).map((account) => {
    const instanceId = account.instanceId;
    const instance = instances[instanceId];
    if (
      !canSelect(account) ||
      instance?.driver !== "codex" ||
      !instance.environment?.some(
        (variable) =>
          variable.name === "OPENAI_API_KEY" &&
          (variable.valueRedacted || typeof variable.value !== "string" || variable.value.trim()),
      )
    )
      return null;
    const { config } = instance;
    const current = billing(instance);
    const choose = async (credential: "subscription" | "apiKey") => {
      if (saving) return;
      if (credential !== current) {
        setSaving(true);
        const saved = await onSave(instanceId, {
          ...instance,
          config: { ...(typeof config === "object" ? config : {}), credential },
        });
        setSaving(false);
        if (!saved) {
          toastManager.add({ type: "error", title: gt`Could not update provider instance` });
          return;
        }
      }
      onSelect(account);
    };
    return (
      <div
        key={instanceId}
        role="group"
        aria-label={account.displayName}
        className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/70 px-2 py-1.5 text-xs"
      >
        <span className="min-w-0 truncate text-muted-foreground">
          {gt({ context: "setting, which credential pays for the provider" })`Bill to`} ·{" "}
          {account.displayName}
        </span>
        <div className="flex rounded-lg border border-border bg-background p-0.5">
          {(["subscription", "apiKey"] as const).map((credential) => (
            <button
              key={credential}
              type="button"
              disabled={saving}
              aria-pressed={credential === current}
              onClick={() => void choose(credential)}
              className="min-h-7 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground pointer-coarse:min-h-10"
            >
              {credential === "apiKey" ? <T>API key</T> : <T>Subscription sign-in</T>}
            </button>
          ))}
        </div>
      </div>
    );
  });
  if (!rows.some(Boolean)) return null;
  return <>{rows}</>;
}
