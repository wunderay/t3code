import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  BillingPriority,
  DEFAULT_SERVER_SETTINGS,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import type { UsageTokenTotals } from "@t3tools/contracts/usage";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { billingInstanceId, addBillingInstances } from "../provider/billingAccounts.ts";
import {
  inspectPriority,
  periodStart,
  firstAvailable,
  budgetState,
  make,
} from "./BillingPriority.ts";
import * as Registry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import { UsageService } from "../usage/UsageService.ts";

const key = ProviderInstanceId.make("work");
const other = ProviderInstanceId.make("secondary");
const driver = ProviderDriverKind.make("codex");
const account = {
  driver,
  config: { credential: "subscription" },
  environment: [{ name: "OPENAI_API_KEY", sensitive: true, value: "synthetic" }],
};
const paid = { instanceId: key, credential: "apiKey", limitCents: 7800 } as const;
const sub = { instanceId: other, credential: "subscription" } as const;
const plan = { enabled: true, reset: "manual", entries: [paid, sub] } as const;
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: { [key]: account, [other]: { driver } },
  billingPriority: plan,
  billingPrioritySince: 0,
};
const api = billingInstanceId(paid, account);

it("allows a paid follow-up only while its source is enabled in the project", () => {
  const project = ProjectId.make("lab");
  assert.isTrue(resolveProjectProviderInstanceEnabled(settings, project, api));
  assert.isFalse(
    resolveProjectProviderInstanceEnabled(
      { ...settings, billingPriority: { ...plan, enabled: false } },
      project,
      api,
    ),
  );
  assert.isFalse(
    resolveProjectProviderInstanceEnabled(
      {
        ...settings,
        projectSettingsOverrides: {
          [project]: { providerInstances: { [key]: { enabled: false } } },
        },
      },
      project,
      api,
    ),
  );
});
const provider = (id: ProviderInstanceId): ServerProvider => ({
  instanceId: id,
  driver,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [{ slug: "sample", name: "Sample", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});
const price = (_model: string, totals: UsageTokenTotals) =>
  Effect.succeed(totals.outputTokens / 100 + totals.uncachedInputTokens / 1000);
const record = Effect.fn("test.record")(function* (
  sql: SqlClient.SqlClient,
  id: string,
  output: number,
  status = "completed",
) {
  const when = "2026-01-03T00:00:00.000Z";
  const payload = JSON.stringify({ rootNodeId: id, modelSelection: { model: "sample" } });
  const usage = JSON.stringify({
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 0,
      outputTokens: output,
      hasSubagents: false,
    },
  });
  yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,completed_at,payload_json)
    VALUES(${id},${id},1,${api},${api},${status},${when},${when},${payload})`;
  yield* sql`INSERT INTO orchestration_v2_projection_nodes(node_id,thread_id,run_id,root_node_id,kind,status,payload_json)
    VALUES(${id},${id},${id},${id},'root',${status},'{}')`;
  yield* sql`INSERT INTO orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,node_id,ordinal,status,completed_at,payload_json)
    VALUES(${id},${id},${id},${id},1,${status},${when},${usage})`;
});

it.effect("serializes paid admissions from two clients through the committed projection", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { withLock } = yield* make;
    const admit = Effect.fn("test.admit")(function* (id: string) {
      const report = yield* inspectPriority(
        settings,
        [provider(api), provider(other)],
        sql,
        price,
        null,
      );
      yield* Effect.yieldNow;
      if (report.selection) yield* record(sql, id, 0, "running");
      return report.selection?.instanceId;
    });
    const starts = yield* Effect.all([withLock(admit("phone")), withLock(admit("desktop"))], {
      concurrency: 2,
    });
    assert.deepEqual(starts.filter(Boolean), [api]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Settings.layerTest({ billingPriority: plan }),
        Registry.layerEmpty,
        Sqlite.layerMemory,
      ),
    ),
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the test needs only this one method of a wide service
    Effect.provideService(UsageService, {
      priceTokens: price,
      readRates: Effect.die("no price lookup"),
      readSummary: () => Effect.die("no transcript scans"),
      refreshRates: Effect.die("no network"),
    }),
  ),
);

it("requires positive integer key budgets and unique credential slots", () => {
  const valid = Schema.is(BillingPriority);
  assert.isTrue(valid(plan));
  assert.isFalse(valid({ ...plan, entries: [paid, paid] }));
  assert.isFalse(valid({ ...plan, entries: [{ ...paid, limitCents: 0 }] }));
  assert.isFalse(valid({ ...plan, entries: [{ ...sub, limitCents: 800 }] }));
  assert.isFalse(valid({ ...plan, entries: [] }));
  assert.isTrue(valid({ ...plan, enabled: false, entries: [] }));
});

it("does not load a second credential until enabled or change the original login", () => {
  const target = { ...settings.providerInstances };
  addBillingInstances({ ...settings, billingPriority: { ...plan, enabled: false } }, target);
  assert.isFalse(Object.hasOwn(target, api));
  addBillingInstances(settings, target);
  assert.deepEqual(target[api]?.config, { credential: "apiKey" });
  assert.deepEqual(target[key]?.config, { credential: "subscription" });
  assert.isUndefined(settings.providerInstances[api]);
});

it("selects in order, blocks unknown spend and never falls past the configured list", () => {
  const states = (
    values: readonly ("ready" | "busy" | "unpriced" | "exhausted" | "unavailable")[],
  ) => firstAvailable(values.map((state) => ({ state })));
  assert.equal(states(["exhausted", "ready", "ready"]), 1);
  assert.equal(states(["busy", "ready"]), null);
  assert.equal(states(["unpriced", "ready"]), null);
  assert.equal(states(["unavailable", "exhausted"]), null);
  assert.equal(
    budgetState(paid, { busy: false, unpriced: false, spentMicros: 77_999_999 }),
    "ready",
  );
  assert.equal(
    budgetState(paid, { busy: false, unpriced: false, spentMicros: 78_000_000 }),
    "exhausted",
  );
  const now = Date.parse("2026-03-03T18:05:00Z");
  assert.equal(
    periodStart({ ...settings, billingPriority: { ...plan, reset: "monthly" } }, now),
    "2026-03-01T00:00:00.000Z",
  );
  assert.equal(
    periodStart({ ...settings, billingPrioritySince: now }, now),
    "2026-03-03T18:05:00.000Z",
  );
});

it.effect(
  "meters one account across threads, switches at the boundary, and respects reset and availability",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const providers = [provider(api), provider(other)];
      const read = inspectPriority(settings, providers, sql, price, null);
      assert.equal((yield* read).selection?.instanceId, api);
      yield* record(sql, "first", 3800);
      assert.equal((yield* read).status.entries[0]?.spentMicros, 38_000_000);
      yield* record(sql, "second", 4000);
      const result = yield* read;
      assert.equal(result.status.entries[0]?.spentMicros, 78_000_000);
      assert.equal(result.selection?.instanceId, other);
      assert.equal(
        (yield* inspectPriority(settings, [provider(api)], sql, price, null)).selection,
        undefined,
      );
      const reset = yield* inspectPriority(
        { ...settings, billingPrioritySince: Date.parse("2026-01-04T00:00:00Z") },
        providers,
        sql,
        price,
        null,
      );
      assert.equal(reset.selection?.instanceId, api);
      assert.equal(reset.status.entries[0]?.spentMicros, 0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("skips a capped key across models and returns to it when its window resets", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const read = (resetsAt: string) =>
      inspectPriority(
        settings,
        [
          {
            ...provider(api),
            usageLimits: {
              checkedAt: "2026-01-03T00:00:00.000Z",
              windows: [
                { id: "weekly", label: "Weekly", kind: "weekly", usedPercent: 100, resetsAt },
              ],
            },
          },
          {
            ...provider(other),
            models: [{ slug: "second", name: "Second", isCustom: false, capabilities: null }],
          },
        ],
        sql,
        price,
        null,
        { instanceId: api, model: "sample" },
      );
    const fallback = yield* read("2099-01-03T00:00:00.000Z");
    assert.equal(fallback.status.entries[0]?.state, "exhausted");
    assert.deepEqual(fallback.selection, { instanceId: other, model: "second" });
    assert.equal((yield* read("1969-01-03T00:00:00.000Z")).selection?.instanceId, api);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "honors a quota rejection before the provider refresh, and pauses at the end of the list",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const read = inspectPriority(settings, [provider(api), provider(other)], sql, price, null);
      yield* record(sql, "limited", 1, "failed");
      const error = JSON.stringify({
        failure: { class: "usage_limit", resetAt: "2099-01-03T00:00:00.000Z" },
      });
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,node_id,ordinal,type,status,updated_at,payload_json)
    VALUES('item','limited','limited','limited',1,'error','failed','2026-01-03T00:00:00.000Z',${error})`;
      assert.equal((yield* read).selection?.instanceId, other);
      yield* record(sql, "network-error", 0, "failed");
      assert.equal((yield* read).selection?.instanceId, other);
      const stop = yield* inspectPriority(
        settings,
        [
          provider(api),
          {
            ...provider(other),
            usageLimits: {
              checkedAt: "2026-01-03T00:00:00.000Z",
              windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 100 }],
            },
          },
        ],
        sql,
        price,
        null,
      );
      assert.isUndefined(stop.selection);
      assert.isNull(stop.status.activeIndex);
      yield* record(sql, "recovered", 1);
      assert.equal((yield* read).selection?.instanceId, api);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("skips a confirmed empty Claude balance on the next turn and keeps Astra options", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const claude = ProviderDriverKind.make("claudeAgent");
    const next = { ...paid, instanceId: other, model: "gpt-6.3-astra" };
    const codexKey = billingInstanceId(next, account);
    const current = {
      instanceId: other,
      model: next.model,
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const read = inspectPriority(
      {
        ...settings,
        billingPriority: { ...plan, entries: [paid, next] },
        providerInstances: {
          [key]: {
            driver: claude,
            environment: [{ name: "ANTHROPIC_API_KEY", sensitive: true, value: "synthetic" }],
          },
          [other]: account,
        },
      },
      [
        { ...provider(api), driver: claude },
        {
          ...provider(codexKey),
          models: [{ slug: next.model, name: "Astra", isCustom: false, capabilities: null }],
        },
      ],
      sql,
      price,
      null,
      current,
    );
    yield* record(sql, "denied", 0, "failed");
    yield* sql`UPDATE orchestration_v2_projection_provider_turns
      SET payload_json=json_set(payload_json,'$.turnTokenUsage.usageStatus','partial')`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,node_id,provider_turn_id,ordinal,type,status,updated_at,payload_json)
      VALUES
        ('notice','denied','denied','child','denied',1,'assistant_message','completed','2026-01-03T00:00:00.000Z','{"text":"Credit balance is too low"}'),
        ('error','denied','denied','denied','denied',2,'error','failed','2026-01-03T00:00:00.000Z','{"failure":{"class":"provider_error","code":"api_error_400"}}')`;
    const result = yield* read;
    assert.deepEqual(result.status.entries[0], { state: "exhausted", spentMicros: 0 });
    assert.deepEqual(result.selection, { ...current, instanceId: codexKey });
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET provider_turn_id='unrelated' WHERE turn_item_id='notice'`;
    assert.isUndefined((yield* read).selection, "a different turn's message is not evidence");
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET provider_turn_id='denied',type='user_message' WHERE turn_item_id='notice'`;
    assert.isUndefined((yield* read).selection, "user text cannot trigger paid fallback");
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET type='assistant_message' WHERE turn_item_id='notice'`;
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_set(payload_json,'$.turnTokenUsage.inputTokens',10)`;
    assert.isUndefined((yield* read).selection, "partial usage with actual tokens must pause");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps Astra on the next chosen login after a pre-generation Codex key restriction", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const model = "gpt-6.3-astra";
    const options = [{ id: "reasoningEffort", value: "high" }];
    const providers = [api, other].map((id) => ({
      ...provider(id),
      models: [{ slug: model, name: "Astra", isCustom: false, capabilities: null }],
    }));
    const read = inspectPriority(settings, providers, sql, price, null, {
      instanceId: key,
      model,
      options,
    });
    yield* record(sql, "restricted", 0, "failed");
    const unavailable = JSON.stringify({
      turnTokenUsage: { usageScope: "main_agent", usageStatus: "unavailable", hasSubagents: false },
    });
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET payload_json=${unavailable}`;
    const error = JSON.stringify({
      failure: {
        class: "provider_error",
        code: "other",
        message: JSON.stringify({ error: { code: "codex_byok_restricted_by_api_credit_promo" } }),
      },
    });
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,node_id,provider_turn_id,ordinal,type,status,updated_at,payload_json)
      VALUES ('e','restricted','restricted','restricted','restricted',1,'error','failed','2026-01-03T00:00:00.000Z',${error})`;
    const result = yield* read;
    assert.equal(result.status.entries[0]?.state, "unavailable");
    assert.deepEqual(result.selection, { instanceId: other, model, options });
    const onlyKey = { ...settings, billingPriority: { ...plan, entries: [paid] } };
    assert.isUndefined((yield* inspectPriority(onlyKey, providers, sql, price, null)).selection);
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,node_id,provider_turn_id,ordinal,type,status,updated_at,payload_json)
      VALUES ('out','restricted','restricted','restricted','restricted',2,'assistant_message','completed','2026-01-03T00:00:00.000Z','{}')`;
    assert.equal(
      (yield* read).status.entries[0]?.state,
      "unpriced",
      "prior output prevents fallback",
    );
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET type='user_message' WHERE turn_item_id='out'`;
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json='{"failure":{"message":"other error"}}' WHERE turn_item_id='e'`;
    assert.equal(
      (yield* read).status.entries[0]?.state,
      "unpriced",
      "generic failure stays paused",
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("does not open a second paid turn or fall through on an incomplete usage record", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const read = inspectPriority(settings, [provider(api), provider(other)], sql, price, null);
    yield* record(sql, "open", 5, "running");
    assert.equal((yield* read).status.entries[0]?.state, "busy");
    assert.isUndefined((yield* read).selection);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed'`;
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET status='completed',payload_json='{}'`;
    assert.equal((yield* read).status.entries[0]?.state, "unpriced");
    assert.isUndefined((yield* read).selection);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
