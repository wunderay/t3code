import {
  billingEntryKey,
  parseBillingLimit,
  type BillingChoice,
} from "@t3tools/client-runtime/billing-priority";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BillingPriorityEntry } from "@t3tools/contracts/settings";
import { T, useGT, useLocale } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useBillingPriority } from "../../hooks/useBillingPriority";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

function toDraft({ instanceId, credential, limitCents, model }: BillingPriorityEntry) {
  return {
    instanceId,
    credential,
    model: model ?? "",
    budget: limitCents === undefined ? "" : (limitCents / 100).toFixed(2),
  };
}

export function BillingPriorityDialog({
  environmentId,
  onClose,
}: {
  environmentId: EnvironmentId;
  onClose: () => void;
}) {
  const billing = useBillingPriority(environmentId);
  return billing.canManage ? <BillingPriorityEditor {...billing} onClose={onClose} /> : null;
}

export function BillingPriorityEditor({
  plan,
  choices,
  status,
  save,
  refresh,
  onClose,
}: Omit<ReturnType<typeof useBillingPriority>, "canManage"> & { onClose: () => void }) {
  const gt = useGT();
  const dollars = new Intl.NumberFormat(useLocale(), {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 6,
  });
  const [original] = useState(plan);
  const [rows, setRows] = useState(() => plan.entries.map(toDraft));
  const [enabled, setEnabled] = useState(plan.enabled);
  const [monthly, setMonthly] = useState(plan.reset === "monthly");
  const [resetNow, setResetNow] = useState(false);
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const refreshOnOpen = useEffectEvent(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read current estimates from the server when opening the editor
  useEffect(() => refreshOnOpen(), []);

  const stale = JSON.stringify(original) !== JSON.stringify(plan);
  const byKey = new Map(choices.map((choice) => [billingEntryKey(choice), choice]));
  const selected = new Set(rows.map(billingEntryKey));
  const available = choices.filter((choice) => !selected.has(billingEntryKey(choice)));
  const needsConsent = enabled && !plan.enabled;
  const invalid = rows.some((row) => row.credential === "apiKey" && !parseBillingLimit(row.budget));
  const canSave =
    !saving && !stale && !invalid && (!enabled || rows.length > 0) && (!needsConsent || consent);
  const nameOf = (entry: BillingPriorityEntry, choice: BillingChoice | undefined) => {
    const method = entry.credential === "apiKey" ? gt`API key` : gt`Subscription`;
    const driver = choice?.driver === "codex" ? "Codex" : "Claude";
    const label = choice?.label ?? entry.instanceId;
    return [choice && !label.startsWith(driver) && driver, label, method]
      .filter(Boolean)
      .join(" · ");
  };
  const move = (index: number, delta: number) => {
    const next = rows.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    setRows(next);
  };
  const commit = async () => {
    if (!canSave) return;
    setSaving(true);
    setFailed(false);
    const entries = rows.map(({ instanceId, credential, model, budget }) => ({
      instanceId,
      credential,
      ...(model ? { model } : {}),
      ...(credential === "apiKey" ? { limitCents: parseBillingLimit(budget)! } : {}),
    }));
    const saved = await save({ enabled, entries, reset: monthly ? "monthly" : "manual" }, resetNow);
    setSaving(false);
    if (saved) onClose();
    else setFailed(true);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            <T>Billing priority</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Use the first available account for each new turn in all local Claude and Codex chats
              on this server.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>
              <Switch checked={enabled} disabled={saving} onCheckedChange={setEnabled} />
              <T>Enable billing priority</T>
            </Label>
            <Button
              variant="ghost"
              size="icon"
              aria-label={gt`Refresh estimates`}
              onClick={refresh}
              disabled={saving}
            >
              <RefreshCwIcon />
            </Button>
          </div>
          {enabled && (
            <div className="space-y-3 rounded-lg border border-warning/32 bg-warning-surface p-3 text-sm">
              <p>
                <T>
                  Future turns in all local Claude and Codex chats can send context to the providers
                  below and use paid API keys. A turn can exceed its estimated budget. Failed turns
                  are never rerun automatically.
                </T>
              </p>
              {needsConsent && (
                <Label>
                  <Checkbox checked={consent} onCheckedChange={setConsent} disabled={saving} />
                  <T>I agree to share context and use paid API keys.</T>
                </Label>
              )}
            </div>
          )}
          {available.length > 0 && rows.length < 32 && (
            <div role="group" aria-label={gt`Add account`} className="grid gap-1.5">
              <span className="text-sm font-medium">{gt`Add account`}</span>
              {available.map((choice) => (
                <Button
                  key={billingEntryKey(choice)}
                  variant="outline"
                  size="sm-touch"
                  className="h-auto min-h-10 w-full justify-start text-left whitespace-normal"
                  disabled={saving}
                  onClick={() => setRows([...rows, toDraft(choice)])}
                >
                  <PlusIcon />
                  <span className="min-w-0 wrap-anywhere">{nameOf(choice, choice)}</span>
                </Button>
              ))}
            </div>
          )}
          {rows.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{gt`Account order`}</span>
              <Button variant="ghost" size="sm-touch" disabled={saving} onClick={() => setRows([])}>
                {gt`Remove all entries`}
              </Button>
            </div>
          )}
          <ol aria-label={gt`Account order`} className="space-y-2">
            {rows.map((row, index) => {
              const key = billingEntryKey(row);
              const choice = byKey.get(key);
              const name = nameOf(row, choice);
              const savedIndex = plan.entries.findIndex((entry) => billingEntryKey(entry) === key);
              const current = status?.entries[savedIndex];
              const active = plan.enabled && status?.activeIndex === savedIndex;
              const limit = parseBillingLimit(row.budget);
              const state = choice ? current?.state : "unavailable";
              const stateLabel = {
                ready: active ? gt`Active` : gt`Ready`,
                unavailable: gt`Account unavailable`,
                exhausted:
                  limit && current && current.spentMicros >= limit * 10_000
                    ? gt`Budget reached`
                    : gt`Usage limit reached`,
                unpriced: gt`No model price`,
                busy: gt`Turn in progress`,
              };
              const change = (patch: Partial<Pick<typeof row, "budget" | "model">>) =>
                setRows(rows.with(index, { ...row, ...patch }));
              return (
                <li key={key} aria-label={name} className="space-y-2 rounded-xl border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-x-2">
                    <div className="min-w-32 flex-1 wrap-anywhere font-medium">
                      {index + 1}. {name}
                    </div>
                    <div className="flex pointer-coarse:gap-3">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={saving || index === 0}
                        aria-label={gt`Move ${{ name }} up`}
                        onClick={() => move(index, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={saving || index === rows.length - 1}
                        aria-label={gt`Move ${{ name }} down`}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        variant="ghost-destructive"
                        size="icon-sm"
                        disabled={saving}
                        aria-label={gt`Remove ${{ name }}`}
                        onClick={() => setRows(rows.toSpliced(index, 1))}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    {choice && choice.models.length > 0 && (
                      <div className="min-w-36 flex-1">
                        <Select
                          value={row.model}
                          disabled={saving}
                          onValueChange={(model) => change({ model: model ?? "" })}
                        >
                          <SelectTrigger aria-label={gt`Model for ${{ name }}`}>
                            <SelectValue>{row.model || gt`Automatic model`}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="">
                              <T>Automatic model</T>
                            </SelectItem>
                            {choice.models.map((model) => (
                              <SelectItem key={model} value={model}>
                                <span className="block max-w-[65vw] truncate">{model}</span>
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    )}
                    {row.credential === "apiKey" && (
                      <label className="grid w-32 max-w-full gap-1 text-xs text-muted-foreground">
                        <T>Budget (USD)</T>
                        <Input
                          inputMode="decimal"
                          value={row.budget}
                          disabled={saving}
                          aria-invalid={!limit}
                          aria-label={gt`Budget (USD) for ${{ name }}`}
                          onChange={(event) => change({ budget: event.target.value })}
                        />
                      </label>
                    )}
                  </div>
                  {row.credential === "apiKey" && !limit && (
                    <p className="text-xs text-destructive">
                      <T>Enter $0.01 to $1,000,000 with up to two decimal places.</T>
                    </p>
                  )}
                  <div className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground">
                    {state && (
                      <span className={active ? "font-medium text-foreground" : undefined}>
                        {stateLabel[state]}
                      </span>
                    )}
                    {current && row.credential === "apiKey" && (
                      <>
                        <span>{gt`${{ amount: dollars.format(current.spentMicros / 1_000_000) }} estimated`}</span>
                        {limit && (
                          <span>{gt`${{ amount: dollars.format(Math.max(0, limit * 10000 - current.spentMicros) / 1_000_000) }} remaining`}</span>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {rows.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {choices.length ? (
                <T>Add an account to enable billing priority.</T>
              ) : (
                <T>Set up a local Claude or Codex account in Providers.</T>
              )}
            </p>
          )}
          <div className="grid gap-3">
            <Label>
              <Switch checked={monthly} disabled={saving} onCheckedChange={setMonthly} />
              <T>Reset monthly (UTC)</T>
            </Label>
            <Label>
              <Checkbox checked={resetNow} disabled={saving} onCheckedChange={setResetNow} />
              <T>Reset estimates on save</T>
            </Label>
          </div>
          {stale && (
            <p role="alert">
              <T>Billing priority changed on this server. Reopen to see the latest plan.</T>
            </p>
          )}
          {failed && (
            <p role="alert">
              <T>Could not save billing priority. Try again.</T>
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canSave} onClick={() => void commit()}>
            {needsConsent ? (
              <T>Save and enable</T>
            ) : !enabled && plan.enabled ? (
              <T>Save and disable</T>
            ) : (
              <T>Save</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
