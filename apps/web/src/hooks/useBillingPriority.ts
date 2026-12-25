import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BillingPriority, BillingPriorityStatus } from "@t3tools/contracts/settings";
import { billingChoices, EMPTY_BILLING_PRIORITY } from "@t3tools/client-runtime/billing-priority";
import { useState } from "react";
import { useStableCallback } from "./useStableCallback";
import { useEnvironmentSettings } from "./useSettings";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

export function useBillingPriority(environmentId: EnvironmentId) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const choices = billingChoices(settings, providers);
  const plan = settings.billingPriority ?? EMPTY_BILLING_PRIORITY;
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canManage = canEdit && canManageProviders;
  const persist = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const getStatus = useAtomCommand(serverEnvironment.billingPriorityStatus, {
    reportFailure: false,
  });
  const [snapshot, setSnapshot] = useState<{
    environmentId: EnvironmentId;
    status: BillingPriorityStatus;
  }>();
  const refresh = useStableCallback(() => {
    if (!canManage) return;
    void getStatus({ environmentId, input: {} }).then((result) => {
      setSnapshot(result._tag === "Success" ? { environmentId, status: result.value } : undefined);
    });
  });
  const save = async (next: BillingPriority, resetNow: boolean) => {
    if (!canManage) return false;
    const result = await persist({
      environmentId,
      input: {
        patch: { billingPriority: next, ...(resetNow ? { resetBillingPriority: true } : {}) },
      },
    });
    if (result._tag !== "Success" || result.value.billingPriority?.enabled !== next.enabled)
      return false;
    refresh();
    return true;
  };
  return {
    canManage,
    plan,
    choices,
    status: snapshot?.environmentId === environmentId ? snapshot.status : undefined,
    refresh,
    save,
  };
}
