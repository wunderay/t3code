import { planApiKeyAccount } from "@t3tools/client-runtime/provider-accounts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ClaudeApiKeyRow } from "./ClaudeApiKeyRow";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { getProviderSummary } from "@t3tools/client-runtime/provider-status";
import { SettingsRow } from "./settingsLayout";

/**
 * The API key that sits beside an account's subscription login. It is an instance of its own
 * (`<account>_api`, own folder) so threads can pick either, but settings show it inside the account.
 */
export function ApiKeyAccountSection({
  environmentId,
  environmentLabel,
  parentId,
  parentName,
  driver,
  instances,
  keyInstanceId,
  keyInstance,
  keyProvider,
  readOnly,
  onUpdate,
  onRemove,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly parentId: ProviderInstanceId;
  readonly parentName: string;
  readonly driver: ProviderDriverKind;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly keyInstanceId: ProviderInstanceId | undefined;
  readonly keyInstance: ProviderInstanceConfig | undefined;
  readonly keyProvider: ServerProvider | undefined;
  readonly readOnly: boolean;
  readonly onUpdate: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly onRemove: (instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [pending, setPending] = useState(false);
  const vendor = driver === "claudeAgent" ? "Anthropic" : "OpenAI";

  if (!keyInstanceId || !keyInstance) {
    const add = async () => {
      setPending(true);
      const plan = planApiKeyAccount({
        parentId,
        driver,
        parentName,
        instances,
        nonce: randomUUID(),
      });
      const result = await persist({ operation: "create", ...plan });
      setPending(false);
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not add the API key`,
          description: error instanceof Error ? error.message : gt`The settings update failed.`,
        });
      }
    };
    return (
      <SettingsRow
        title={gt`API key`}
        description={gt`Add an ${{ vendor }} API key beside this sign-in. Threads can then run on either one.`}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={readOnly || pending}
            onClick={() => void add()}
          >
            <T>Add API key</T>
          </Button>
        }
      />
    );
  }

  const remove = (
    <Button
      size="sm"
      variant="ghost"
      disabled={readOnly}
      onClick={() => onRemove(keyInstanceId, keyInstance)}
    >
      <T>Remove</T>
    </Button>
  );
  if (driver === "claudeAgent") {
    return (
      <>
        <ClaudeApiKeyRow
          instance={keyInstance}
          environmentLabel={environmentLabel}
          readOnly={readOnly}
          onUpdate={(next) => onUpdate(keyInstanceId, keyInstance, next)}
        />
        <SettingsRow
          title={keyInstance.displayName ?? gt`API key`}
          description={gt`Pick it in a thread's model picker to bill that thread to the key.`}
          control={remove}
        />
      </>
    );
  }
  return (
    <>
      <SettingsRow
        title={keyInstance.displayName ?? gt`API key`}
        description={gt`${{ status: getProviderSummary(keyProvider, m).headline }}. Pick it in a thread's model picker to bill that thread to the key.`}
        control={remove}
      />
      {!readOnly && keyProvider?.setup?.canAuthenticate ? (
        <ProviderAuthenticationSection
          key={`${environmentId}:${keyInstanceId}`}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={keyInstanceId}
          provider={keyProvider}
          readOnly={readOnly}
        />
      ) : null}
    </>
  );
}
