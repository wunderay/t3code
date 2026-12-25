import { ACCOUNT_DRIVERS, planProviderAccount } from "@t3tools/client-runtime/provider-accounts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { SettingsRow } from "./settingsLayout";

/** Adds a Claude or Codex account with its own config folder, then signs it in on the environment. */
export function AddProviderAccountDialog({
  environmentId,
  environmentLabel,
  driver,
  onClose,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly driver: ProviderDriverKind;
  readonly onClose: () => void;
  readonly onCreated?:
    | ((instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void)
    | undefined;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const settings = useEnvironmentSettings(environmentId);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const label = ACCOUNT_DRIVERS.find((account) => account.driver === driver)?.label ?? driver;
  const isClaude = driver === "claudeAgent";
  const [name, setName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [pending, setPending] = useState(false);
  const [instanceId, setInstanceId] = useState<ProviderInstanceId | null>(null);

  const create = async () => {
    if (pending || !name.trim() || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    setPending(true);
    const plan = planProviderAccount({
      driver,
      name,
      ...(isClaude ? { apiKey } : {}),
      nonce: randomUUID(),
      instances: settings.providerInstances ?? {},
    });
    const result = await persist({ operation: "create", ...plan });
    setPending(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not add the account`,
        description: error instanceof Error ? error.message : gt`The settings update failed.`,
      });
      return;
    }
    onCreated?.(plan.instanceId, driver);
    if (isClaude && apiKey.trim()) {
      toastManager.add({
        type: "success",
        title: gt`${{ name: plan.instance.displayName }} added`,
      });
      onClose();
      return;
    }
    setInstanceId(plan.instanceId);
  };

  const header = (
    <WizardHeader
      title={gt`Add ${{ provider: label }} account`}
      description={gt`Each account gets its own ${{ provider: label }} config folder on ${{ environment: environmentLabel }}, and signs in there.`}
    />
  );
  if (instanceId)
    return (
      <AccountSignInDialog
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        header={header}
        onClose={onClose}
      />
    );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <WizardPopup size="wide">
        {header}
        <>
          <WizardPanel>
            <form
              id="add-provider-account"
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <SettingsRow
                title={gt`Account name`}
                description={gt`Shown in the provider list and model picker.`}
                control={
                  <Input
                    aria-label={gt`Account name`}
                    value={name}
                    disabled={pending}
                    placeholder={gt`e.g. Personal or Work`}
                    onChange={(event) => setName(event.target.value)}
                  />
                }
              />
              {isClaude ? (
                <SettingsRow
                  title={gt`API key`}
                  description={gt`Optional. Leave empty to sign in with Claude next; a key is stored as a secret.`}
                  control={
                    <Input
                      aria-label={gt`Anthropic API key`}
                      type="password"
                      autoComplete="off"
                      value={apiKey}
                      disabled={pending}
                      onChange={(event) => setApiKey(event.target.value)}
                    />
                  }
                />
              ) : null}
            </form>
          </WizardPanel>
          <WizardFooter>
            <Button variant="outline" size="sm" disabled={pending} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              size="sm"
              form="add-provider-account"
              disabled={pending || !name.trim() || !canManageProviders}
            >
              {pending
                ? gt`Adding account…`
                : isClaude && apiKey.trim()
                  ? gt({ context: "button, adds the account" })`Add`
                  : gt`Continue`}
            </Button>
          </WizardFooter>
        </>
      </WizardPopup>
    </Dialog>
  );
}

/**
 * While the environment runs this account's sign-in, closing would leave that login running until it
 * expires, so the dialog stays open until the user cancels it from the sign-in row.
 */
function AccountSignInDialog({
  environmentId,
  environmentLabel,
  instanceId,
  header,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly header: ReactNode;
  readonly onClose: () => void;
}) {
  const phase = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
  ).data?.phase;
  const signingIn = phase === "starting" || phase === "waiting" || phase === "verifying";
  return (
    <Dialog open onOpenChange={(open) => !open && !signingIn && onClose()}>
      <WizardPopup size="wide" showCloseButton={!signingIn}>
        {header}
        <ProviderWizardAuthenticationStep
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={instanceId}
          onFinish={onClose}
        />
      </WizardPopup>
    </Dialog>
  );
}
