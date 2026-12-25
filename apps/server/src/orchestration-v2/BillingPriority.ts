import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import { type ServerProvider, isProviderAvailable } from "@t3tools/contracts/server";
import {
  type BillingPriorityEntry,
  type BillingPriorityStatus,
  type ServerSettings,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import type { UsageTokenTotals } from "@t3tools/contracts/usage";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import {
  billingConfig,
  billingInstanceId,
  billingSource,
  hasBillingKey,
  isBillingInstance,
  supportsBilling,
} from "../provider/billingAccounts.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { UsageService } from "../usage/UsageService.ts";

type Price = UsageService["Service"]["priceTokens"];
type Progress = BillingPriorityStatus["entries"][number];
type Charge = {
  readonly spentMicros: number;
  readonly unpriced: boolean;
  readonly busy: boolean;
  readonly rejected?: "exhausted" | "unavailable";
};
type Selection = { readonly state: Progress["state"]; readonly selection?: ModelSelection };

export function periodStart(
  settings: Pick<ServerSettings, "billingPriority" | "billingPrioritySince">,
  now: number,
) {
  const monthly =
    settings.billingPriority?.reset === "monthly"
      ? DateTime.toEpochMillis(DateTime.startOf(DateTime.makeUnsafe(now), "month"))
      : 0;
  return DateTime.formatIso(
    DateTime.makeUnsafe(Math.max(monthly, settings.billingPrioritySince ?? 0)),
  );
}

const parseUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));

interface UsageRow {
  readonly model: string;
  readonly turn_usage: string | null;
  readonly turn_status: string | null;
  readonly run_status: string;
  readonly dropped: number | null;
  readonly rejected: Charge["rejected"] | null;
}

// Claude splits its 400 and balance notice across two items. Codex wraps the refusal
// in JSON. Keep the messages in SQLite and never infer a rejection from user text.
const readCharge = Effect.fn("BillingPriority.readCharge")(function* (
  sql: SqlClient.SqlClient,
  id: ProviderInstanceId,
  since: string,
  price: Price,
): Effect.fn.Return<Charge, SqlError.SqlError> {
  const rows = yield* sql<UsageRow>`
    SELECT COALESCE(json_extract(t.payload_json,'$.model'),json_extract(r.payload_json,'$.modelSelection.model')) AS model,
           json_extract(t.payload_json,'$.turnTokenUsage') AS turn_usage,
           json_extract(t.payload_json,'$.promptDropped') AS dropped,
           r.status AS run_status, t.status AS turn_status,
           CASE WHEN r.status='failed' AND t.status='failed' THEN (
             SELECT CASE
               WHEN json_extract(e.payload_json,'$.failure.code')='api_error_400'
                 AND EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items m
                   WHERE m.run_id=e.run_id AND m.provider_turn_id=e.provider_turn_id
                     AND m.type='assistant_message'
                     AND lower(trim(json_extract(m.payload_json,'$.text'),' .'))='credit balance is too low')
                 THEN 'exhausted'
               WHEN json_valid(json_extract(e.payload_json,'$.failure.message')) THEN
                 CASE WHEN json_extract(json_extract(e.payload_json,'$.failure.message'),'$.error.code')
                       ='codex_byok_restricted_by_api_credit_promo'
                   AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items m
                     WHERE m.run_id=e.run_id AND m.type IN ('assistant_message','command_execution','dynamic_tool','subagent'))
                   THEN 'unavailable' END
             END FROM orchestration_v2_projection_turn_items e
             WHERE e.run_id=r.run_id AND e.provider_turn_id=t.provider_turn_id
               AND e.type='error' AND e.status='failed'
             ORDER BY e.ordinal DESC LIMIT 1
           ) END AS rejected
    FROM orchestration_v2_projection_runs r
    LEFT JOIN orchestration_v2_projection_nodes n ON n.run_id=r.run_id AND n.node_id=json_extract(r.payload_json,'$.rootNodeId')
    LEFT JOIN orchestration_v2_projection_provider_turns t ON t.node_id=n.node_id
    WHERE r.provider_instance_id=${id} AND r.status NOT IN ('queued','preparing')
      AND (r.status IN ('starting','running','waiting') OR
        COALESCE(t.completed_at,r.completed_at,r.requested_at) >= ${since})
    ORDER BY COALESCE(t.completed_at,r.completed_at,r.requested_at) DESC, r.run_id DESC
  `;
  let busy = false;
  let unpriced = false;
  let rejected: Charge["rejected"];
  const byModel = new Map<string, UsageTokenTotals>();
  for (const row of rows) {
    if (
      ["starting", "running", "waiting"].includes(row.run_status) ||
      row.turn_status === "running" ||
      row.turn_status === "pending"
    ) {
      busy = true;
      continue;
    }
    if (row.dropped || (row.turn_status === null && row.run_status !== "completed")) continue;
    const parsed = row.turn_usage === null ? undefined : parseUsage(row.turn_usage);
    const u = parsed?._tag === "Some" ? parsed.value : undefined;
    if (u?.localCommand) continue;
    if (
      row.rejected &&
      u &&
      ((u.inputTokens === 0 && u.outputTokens === 0) ||
        (row.rejected === "unavailable" &&
          u.usageStatus === "unavailable" &&
          u.inputTokens === undefined &&
          u.outputTokens === undefined)) &&
      !u.cachedInputTokens &&
      !u.cacheCreationTokens &&
      !u.reasoningTokens &&
      !u.hasSubagents &&
      !u.otherUsage
    ) {
      if (row === rows[0]) rejected = row.rejected;
      continue;
    }
    if (
      !u ||
      u.usageStatus !== "complete" ||
      (u.models?.length ?? 0) > 1 ||
      (u.hasSubagents && !u.otherUsage)
    ) {
      unpriced = true;
      continue;
    }
    const model = u.models?.[0] ?? row.model;
    if (!model) {
      unpriced = true;
      continue;
    }
    const old = byModel.get(model);
    const cached = u.cachedInputTokens ?? 0;
    const created = u.cacheCreationTokens ?? 0;
    byModel.set(model, {
      uncachedInputTokens:
        (old?.uncachedInputTokens ?? 0) +
        Math.max(0, u.inputTokens - cached - created) +
        (u.otherUsage?.inputTokens ?? 0),
      cachedInputTokens: (old?.cachedInputTokens ?? 0) + cached,
      cacheCreationTokens: (old?.cacheCreationTokens ?? 0) + created,
      outputTokens: (old?.outputTokens ?? 0) + u.outputTokens + (u.otherUsage?.outputTokens ?? 0),
      reasoningTokens: (old?.reasoningTokens ?? 0) + (u.reasoningTokens ?? 0),
    });
  }
  let spentMicros = 0;
  for (const [model, totals] of byModel) {
    const cost = yield* price(model, totals);
    if (cost === null || !Number.isFinite(cost) || cost < 0) unpriced = true;
    else spentMicros += Math.ceil(cost * 1_000_000);
  }
  return { spentMicros, unpriced, busy, ...(rejected ? { rejected } : {}) };
});

const pricedProbe: UsageTokenTotals = {
  uncachedInputTokens: 1000,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 1000,
  reasoningTokens: 0,
};

function chooseModel(
  provider: ServerProvider,
  row: BillingPriorityEntry,
  current?: ModelSelection,
): ModelSelection | undefined {
  const find = (slug: string | undefined) => provider.models.find((model) => model.slug === slug);
  const model = row.model
    ? find(row.model)
    : (find(current?.model) ??
      provider.models.find((m) => m.isDefault) ??
      provider.models.find((m) => !m.isLegacy));
  if (!model) return undefined;
  return current?.model === model.slug
    ? { ...current, instanceId: provider.instanceId }
    : { instanceId: provider.instanceId, model: model.slug };
}

export function firstAvailable(rows: ReadonlyArray<Pick<Progress, "state">>): number | null {
  for (const [index, row] of rows.entries()) {
    if (row.state === "ready") return index;
    // Do not spend a second key just because an earlier key has an open or unmetered turn.
    if (row.state === "busy" || row.state === "unpriced") return null;
  }
  return null;
}

export function budgetState(row: BillingPriorityEntry, charge: Charge): Progress["state"] {
  if (charge.busy) return "busy";
  if (charge.unpriced) return "unpriced";
  if (charge.rejected) return charge.rejected;
  return row.limitCents !== undefined && charge.spentMicros >= row.limitCents * 10_000
    ? "exhausted"
    : "ready";
}

function allowedProvider(provider: ServerProvider | undefined) {
  return (
    provider?.enabled &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    isProviderAvailable(provider) &&
    provider.status !== "error"
  );
}

// A provider rejection can arrive before its quota snapshot. A later successful run
// supersedes the rejection. A manual reset clears a rejection with no reset time.
const reachedProviderLimit = Effect.fn("BillingPriority.reachedProviderLimit")(function* (
  sql: SqlClient.SqlClient,
  id: ProviderInstanceId,
  now: number,
  since: string,
) {
  const latest = yield* sql<{ reset_at: string | null; failed_at: string }>`
    SELECT json_extract(i.payload_json,'$.failure.resetAt') AS reset_at,i.updated_at AS failed_at
    FROM orchestration_v2_projection_turn_items i
    WHERE i.type='error' AND i.status='failed'
      AND i.run_id=(
        SELECT r.run_id FROM orchestration_v2_projection_runs r
        WHERE r.provider_instance_id=${id} AND (r.status='completed' OR
          (r.status='failed' AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items e
            WHERE e.run_id=r.run_id AND e.type='error' AND e.status='failed'
              AND json_extract(e.payload_json,'$.failure.class')='usage_limit'
          )))
        ORDER BY completed_at DESC,run_id DESC LIMIT 1
      )
      AND json_extract(i.payload_json,'$.failure.class')='usage_limit'
    ORDER BY i.updated_at DESC LIMIT 1
  `;
  const rejection = latest[0];
  if (!rejection) return false;
  const reset = rejection.reset_at && Date.parse(rejection.reset_at);
  return typeof reset === "number" && Number.isFinite(reset)
    ? reset > now
    : rejection.failed_at >= since;
});

const select = Effect.fn("BillingPriority.select")(function* (
  settings: ServerSettings,
  providers: readonly ServerProvider[],
  sql: SqlClient.SqlClient,
  price: Price,
  now: number,
  since: string,
  entry: BillingPriorityEntry,
  projectId: ProjectId | null,
  current?: ModelSelection,
) {
  const source = billingSource(settings, entry.instanceId);
  const missing: Selection = { state: "unavailable" };
  if (!source || !supportsBilling(source)) return { ...missing, spentMicros: 0 };
  const id = billingInstanceId(entry, source);
  const paid = entry.credential === "apiKey";
  const charge = paid
    ? yield* readCharge(sql, id, since, price)
    : { spentMicros: 0, busy: false, unpriced: false };
  const progress = { spentMicros: charge.spentMicros };
  if (!charge.busy && (yield* reachedProviderLimit(sql, id, now, since)))
    return { ...progress, state: "exhausted" as const };
  const state = budgetState(entry, charge);
  if (state !== "ready") return { ...progress, state };
  const routed = providers.find((p) => p.instanceId === id);
  if (
    !routed ||
    routed.driver !== source.driver ||
    !allowedProvider(routed) ||
    (id !== entry.instanceId && Object.hasOwn(settings.providerInstances, id)) ||
    !resolveProjectProviderInstanceEnabled(settings, projectId, entry.instanceId) ||
    (paid && !hasBillingKey(source)) ||
    (!paid && routed.auth.type === "apiKey")
  )
    return { ...progress, ...missing };
  let selection = chooseModel(routed, entry, current);
  if (!selection) return { ...progress, ...missing };
  if (paid) {
    // Family aliases such as "sonnet" can lack prices. Automatic may choose a
    // priced catalog model. Never substitute a different explicitly selected model.
    const candidates = entry.model
      ? [selection.model]
      : [
          selection.model,
          ...routed.models
            .filter((m) => !m.isLegacy && !m.isCustom && m.slug !== selection?.model)
            .map((m) => m.slug),
        ];
    let priced = false;
    for (const model of candidates) {
      const estimate = yield* price(model, pricedProbe);
      if (estimate !== null && Number.isFinite(estimate) && estimate > 0) {
        if (model !== selection.model) selection = { instanceId: id, model };
        priced = true;
        break;
      }
    }
    if (!priced) return { ...progress, state: "unpriced" as const };
  }
  if (exhaustedUsageWindow(routed, now, selection.model))
    return { ...progress, state: "exhausted" as const };
  return { ...progress, state, selection };
});

export const inspectPriority = Effect.fn("BillingPriority.inspect")(function* (
  settings: ServerSettings,
  providers: readonly ServerProvider[],
  sql: SqlClient.SqlClient,
  price: Price,
  projectId: ProjectId | null,
  current?: ModelSelection,
) {
  const now = yield* Clock.currentTimeMillis;
  const since = periodStart(settings, now);
  const rows = yield* Effect.forEach(settings.billingPriority?.entries ?? [], (entry) =>
    select(settings, providers, sql, price, now, since, entry, projectId, current),
  );
  const activeIndex = firstAvailable(rows);
  const status: BillingPriorityStatus = {
    activeIndex: settings.billingPriority?.enabled ? activeIndex : null,
    periodStart: since,
    entries: rows.map(({ state, spentMicros }) => ({ state, spentMicros })),
  };
  const selected = activeIndex === null ? undefined : rows[activeIndex];
  const selection = selected && "selection" in selected ? selected.selection : undefined;
  return { status, selection };
});

const inAdmission = Context.Reference<boolean>("t3/billing/Admission", {
  defaultValue: () => false,
});
export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService;
  const providers = yield* ProviderRegistry;
  const usage = yield* UsageService;
  const sql = yield* SqlClient.SqlClient;
  const lock = yield* Semaphore.make(1);
  const route = Effect.fn("BillingPriority.route")(function* (
    selection: ModelSelection,
    projectId: ProjectId | null,
  ) {
    const settings = yield* settingsService.getSettings;
    if (!settings.billingPriority?.enabled) return selection;
    const source = billingSource(settings, selection.instanceId);
    if (
      !isBillingInstance(selection.instanceId) &&
      (!source ||
        (source.driver !== "claudeAgent" && source.driver !== "codex") ||
        billingConfig(source).cloud)
    )
      return selection;
    const result = yield* inspectPriority(
      settings,
      yield* providers.getProviders,
      sql,
      usage.priceTokens,
      projectId,
      selection,
    );
    return result.selection;
  });
  // Serialize selection through commit across thread locks. A committed paid run
  // remains busy until the server has its token counts.
  const withLock = Effect.fn("BillingPriority.withLock")(function* <A, E, R>(
    dispatch: Effect.Effect<A, E, R>,
  ) {
    if (yield* inAdmission) return yield* dispatch;
    const enabled = yield* settingsService.getSettings.pipe(
      Effect.map((s) => s.billingPriority?.enabled === true),
      Effect.orElseSucceed(() => true),
    );
    return yield* enabled
      ? lock.withPermits(1)(dispatch.pipe(Effect.provideService(inAdmission, true)))
      : dispatch;
  });
  return { route, withLock };
});

export class BillingRouter extends Context.Service<BillingRouter, Effect.Success<typeof make>>()(
  "t3/orchestration-v2/BillingPriority/BillingRouter",
) {}
export const layer = Layer.effect(BillingRouter, make);
