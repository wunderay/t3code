import { useAtomValue } from "@effect/atom-react";
import {
  USAGE_PRICE_FIELDS,
  isUsagePriceEdit,
} from "@t3tools/client-runtime/state/usage-price-form";
import {
  usageAliasCell,
  usagePriceCell,
  usagePriceIssueMessage,
  usagePriceTableChanges,
  type UsagePriceDraft,
} from "@t3tools/client-runtime/state/usage-price-table";
import {
  writeUsagePrices,
  type UsagePriceTarget,
  type UsagePriceWriteResult,
} from "@t3tools/client-runtime/state/usage-price-targets";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { msg, useGT, useLocale, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import type { EnvironmentUsageStatus } from "../../state/usage";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsError, SettingsTextInput } from "../settings/ProviderSettingsPage";

const priceTargets = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom)].map(([environmentId, environment]) => {
    const capabilities = environment.serverConfig?.environment.capabilities;
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return {
      environmentId,
      label: environment.entry.target.label,
      prices: settings?.usagePriceOverrides ?? null,
      aliases: capabilities?.usageModelAliases ? (settings?.usageModelAliases ?? null) : null,
      unavailable:
        environment.connection.phase !== "connected"
          ? msg("Offline")
          : !settings || !capabilities?.usagePriceOverrides
            ? msg("Prices not loaded")
            : !get(serverEnvironment.updateSettings.permissionAtom(environmentId))
              ? msg("Read-only access")
              : null,
    };
  }),
);

function draftFor(model: string, isNew: boolean): UsagePriceDraft {
  return { id: model, model, isNew, values: {} };
}

export function UsagePrices({
  environments,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<UsagePriceDraft | null>(null);
  const [results, setResults] = useState<ReadonlyMap<EnvironmentId, UsagePriceWriteResult>>(
    new Map(),
  );
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const targets: UsagePriceTarget[] = useAtomValue(priceTargets)
    .filter((target) => environments.some((env) => env.environmentId === target.environmentId))
    .map((target) => ({
      ...target,
      unavailable: target.unavailable === null ? null : m(target.unavailable),
    }));
  const title = gt`Custom model prices`;
  const labels = targets.map((target) => target.label).join(", ");
  if (!open)
    return (
      <SettingsSection>
        <ListActionRow label={title} description={labels} onPress={() => setOpen(true)} />
      </SettingsSection>
    );

  const models = new Set(
    targets.flatMap((target) => [
      ...Object.keys(target.prices ?? {}),
      ...Object.keys(target.aliases ?? {}),
    ]),
  );
  const start = (next: UsagePriceDraft | null) => {
    setDraft(next);
    setResults(new Map());
  };
  const locked = pending || (results.size > 0 && draft !== null);
  const remaining = targets.filter(
    (target) => results.get(target.environmentId)?.status !== "saved",
  );
  const model = draft?.model.trim() ?? "";
  const alias = usageAliasCell(targets, model, m);
  const mapped = (draft?.alias ?? alias.value).trim() !== "";
  const suggestions =
    draft?.isNew && model
      ? [
          ...new Set([
            ...models,
            ...environments.flatMap(
              (env) => env.summary?.buckets.map((bucket) => bucket.model) ?? [],
            ),
          ]),
        ]
          .filter(
            (name) =>
              name.toLowerCase().includes(model.toLowerCase()) &&
              (model !== name || models.has(name)),
          )
          .slice(0, 5)
      : [];
  const plans = remaining.map((target) => ({
    target,
    ...usagePriceTableChanges(target, draft ? [draft] : []),
  }));
  const failed = plans.find((plan) => !plan.target.unavailable && plan.errors.size);
  const issue = failed?.errors.get(draft?.id ?? "");
  const error =
    draft?.isNew && models.has(model) && !locked
      ? gt`This model already has a row. Edit its prices there.`
      : failed && issue
        ? usagePriceIssueMessage(issue, [failed.target.label], locale, m)
        : undefined;
  const save = async () => {
    if (lock.current || !draft || error) return;
    lock.current = true;
    setPending(true);
    const next = new Map(results);
    await writeUsagePrices({
      targets: remaining,
      changes: new Map(plans.map((plan) => [plan.target.environmentId, plan.changes])),
      resolve: m,
      write: async (input) =>
        readEnvironmentScope(input.environmentId, AuthSettingsWriteScope)
          ? update(input)
          : { _tag: "Failure" },
      onResult: (id, result) => {
        next.set(id, result);
      },
    }).finally(() => {
      setPending(false);
      lock.current = false;
    });
    setResults(next);
    if ([...next.values()].every((result) => result.status === "saved")) setDraft(null);
  };
  return (
    <SettingsSection
      title={title}
      footer={
        draft
          ? gt`Blank cache rates use the input price. Enter 0 for free tokens. A mapped model’s usage counts as the model it maps to.`
          : undefined
      }
    >
      <View className="gap-1 px-4 pt-3 pb-2">
        <Text className="font-t3-medium text-foreground">{gt`Apply to`}</Text>
        {targets.map((target) => {
          const result = results.get(target.environmentId);
          const detail =
            result?.status === "saved" ? gt`Saved` : (result?.error ?? target.unavailable);
          return (
            <Text
              key={target.environmentId}
              className={
                result?.status === "failed" ? "text-danger-foreground" : "text-foreground-muted"
              }
            >
              {target.label}
              {detail ? " · " + detail : ""}
            </Text>
          );
        })}
      </View>
      {draft === null ? (
        <>
          {[...models].sort().map((name) => (
            <ListActionRow
              key={name}
              label={name}
              detail={usageAliasCell(targets, name, m).value}
              onPress={() => start(draftFor(name, false))}
            />
          ))}
          <ListActionRow
            label={gt`Add model`}
            disabled={!targets.some((target) => !target.unavailable)}
            onPress={() => start(draftFor("", true))}
          />
          <ListActionRow
            label={gt`Close`}
            onPress={() => {
              setOpen(false);
              start(null);
            }}
          />
        </>
      ) : (
        <>
          <View className="gap-3 px-4 py-3">
            {draft.isNew ? (
              <SettingsTextInput
                accessibilityLabel={gt`Model ID`}
                placeholder={gt`Model ID`}
                editable={!locked}
                value={draft.model}
                onChangeText={(value) => setDraft({ ...draft, model: value })}
              />
            ) : (
              <Text className="font-t3-medium text-foreground">{model}</Text>
            )}
            {!locked &&
              suggestions.map((name) => (
                <ListActionRow
                  key={name}
                  label={name}
                  onPress={() =>
                    start(models.has(name) ? draftFor(name, false) : { ...draft, model: name })
                  }
                />
              ))}
            {draft.removed ? (
              <Text className="text-danger-foreground">{gt`Reset price for ${{ model }} to automatic`}</Text>
            ) : (
              <>
                {targets.every((target) => target.aliases !== null) ? (
                  <View className="gap-1">
                    <Text className="text-foreground-muted">{gt`Map to`}</Text>
                    <SettingsTextInput
                      accessibilityLabel={gt`Map to`}
                      editable={!locked}
                      placeholder={alias.placeholder}
                      value={draft.alias ?? alias.value}
                      onChangeText={(value) => setDraft({ ...draft, alias: value })}
                    />
                  </View>
                ) : null}
                {mapped ? null : (
                  <>
                    <Text className="text-foreground-muted">{gt`USD / million tokens`}</Text>
                    <View className="flex-row flex-wrap justify-between gap-y-2">
                      {USAGE_PRICE_FIELDS.map(({ key, label }) => {
                        const cell = usagePriceCell(targets, model, key, m);
                        const value = draft.values[key] ?? cell.value;
                        return (
                          <View key={key} className="w-[48%] gap-1">
                            <Text className="text-foreground">{m(label)}</Text>
                            <SettingsTextInput
                              accessibilityLabel={m(label)}
                              editable={!locked}
                              keyboardType="decimal-pad"
                              value={value}
                              placeholder={cell.placeholder}
                              onChangeText={(next) => {
                                if (isUsagePriceEdit(value, next))
                                  setDraft({ ...draft, values: { ...draft.values, [key]: next } });
                              }}
                            />
                          </View>
                        );
                      })}
                    </View>
                  </>
                )}
              </>
            )}
            {model && !locked ? <SettingsError message={error} /> : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              <ControlPill
                variant="pill"
                disabled={pending}
                label={gt`Cancel`}
                onPress={() => start(null)}
              />
              <ControlPill
                variant="primary"
                loading={pending}
                disabled={
                  !!error ||
                  !model ||
                  !remaining.some((t) => !t.unavailable) ||
                  (!locked && !plans.some((p) => p.changes.length))
                }
                label={results.size ? gt`Retry failed saves` : gt`Save changes`}
                onPress={() => void save()}
              />
            </View>
          </View>
          {!draft.isNew && !locked ? (
            <ListActionRow
              tone="danger"
              label={draft.removed ? gt`Undo reset` : gt`Reset to automatic`}
              onPress={() => setDraft({ ...draft, removed: !draft.removed })}
            />
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}
