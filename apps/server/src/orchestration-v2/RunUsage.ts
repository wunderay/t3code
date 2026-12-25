import { CommandId, IsoDateTime, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { windowLimitsModel } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import type { OrchestratorV2Error } from "./Orchestrator.ts";

const WindowKind = Schema.Literals(["weekly", "session", "monthly", "other"]);
const Percent = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
export const UsageRequest = Schema.Struct({
  stopAtRemainingPercent: Schema.optional(Percent),
  window: Schema.optional(WindowKind),
  cancelStop: Schema.optional(Schema.Boolean),
});
export const UsageResult = Schema.Struct({
  status: Schema.Literals(["available", "unavailable", "needsUsageAccess", "stale", "unsupported"]),
  checkedAt: Schema.optional(IsoDateTime),
  windows: Schema.Array(
    Schema.Struct({
      kind: WindowKind,
      usedPercent: Percent,
      remainingPercent: Percent,
      resetsAt: Schema.optional(IsoDateTime),
      windowDurationMins: Schema.optional(Schema.Number),
    }),
  ),
  stopAtRemainingPercent: Schema.optional(Percent),
  window: Schema.optional(WindowKind),
});
type Stop = { readonly stopAtRemainingPercent: number; readonly window: typeof WindowKind.Type };
type Owner = Pick<OrchestrationV2ThreadShell, "id" | "providerInstanceId" | "modelSelection"> & {
  readonly activeRunId: RunId;
};
type Registry = Pick<ProviderRegistry["Service"], "getProviders" | "refreshUsageLimits">;

// Only numerical limits leave the host. Labels, links and credential identifiers stay private.
export function usageSnapshot(
  provider: ServerProvider | undefined,
  model: string,
  now: number,
): typeof UsageResult.Type {
  const limits = provider?.usageLimits;
  if (limits?.needsUsageAccess) return { status: "needsUsageAccess", windows: [] };
  if (limits?.unavailable?.reason === "unsupported") return { status: "unsupported", windows: [] };
  if (!limits) return { status: "unavailable", windows: [] };
  const { checkedAt } = limits;
  if (limits.unavailable || now - Date.parse(checkedAt) > 10 * 60_000)
    return { status: "stale", checkedAt, windows: [] };
  const windows = limits.windows
    .filter(
      (w) =>
        windowLimitsModel(w, model) &&
        (!w.modelIds || w.modelIds.includes(model)) &&
        (!w.providerIds || w.providerIds.includes(model.split("/")[0] ?? "")) &&
        (!w.resetsAt || Date.parse(w.resetsAt) > now),
    )
    .map(({ kind, usedPercent, resetsAt, windowDurationMins }) => ({
      kind,
      usedPercent,
      remainingPercent: 100 - usedPercent,
      resetsAt,
      windowDurationMins,
    }));
  return { status: windows.length ? "available" : "unavailable", checkedAt, windows };
}

type Host = {
  readonly getThreadShell: (
    id: ThreadId,
  ) => Effect.Effect<
    Pick<OrchestrationV2ThreadShell, "activeRunId" | "providerInstanceId"> | null,
    OrchestratorV2Error
  >;
  readonly dispatch: (input: {
    type: "run.interrupt";
    threadId: ThreadId;
    commandId: CommandId;
    runId: RunId;
    reason: string;
    holdQueue: true;
  }) => Effect.Effect<unknown, OrchestratorV2Error>;
};
export function makeRunUsage(scope: Scope.Scope, host: Host) {
  const stops = new Map<RunId, Stop>();
  return Effect.fn("RunUsage.inspect")(function* (
    owner: Owner,
    registry: Registry,
    input: typeof UsageRequest.Type,
  ) {
    const { id: threadId, activeRunId: runId, providerInstanceId, modelSelection } = owner;
    const snapshot = Effect.gen(function* () {
      const provider = (yield* registry.getProviders).find(
        (p) => p.instanceId === providerInstanceId,
      );
      return usageSnapshot(provider, modelSelection.model, yield* Clock.currentTimeMillis);
    });
    const refresh = registry
      .refreshUsageLimits(providerInstanceId)
      .pipe(Effect.timeoutOption("8 seconds"));
    if (input.cancelStop) stops.delete(runId);
    yield* refresh;
    const initial = yield* snapshot;
    const window = input.window ?? "weekly";
    const { stopAtRemainingPercent } = input;
    if (
      !input.cancelStop &&
      stopAtRemainingPercent !== undefined &&
      initial.windows.some((w) => w.kind === window)
    ) {
      const stop = { window, stopAtRemainingPercent };
      stops.set(runId, stop);
      // The MCP request ends immediately. Its run, not the connection, owns the guard.
      yield* Effect.gen(function* () {
        let ticks = 0;
        while (stops.get(runId) === stop) {
          const current = yield* snapshot;
          const applicable = current.windows.filter((w) => w.kind === window);
          const reached = applicable.some((w) => w.remainingPercent <= stopAtRemainingPercent);
          if (reached || !applicable.length || ticks % 5 === 0) {
            const shell = yield* host.getThreadShell(threadId);
            if (
              shell?.activeRunId !== runId ||
              shell.providerInstanceId !== providerInstanceId ||
              stops.get(runId) !== stop
            )
              return;
            if (reached || !applicable.length) {
              yield* host.dispatch({
                type: "run.interrupt",
                threadId,
                runId,
                commandId: CommandId.make("usage-stop:" + runId),
                holdQueue: true,
                reason: reached
                  ? `Reached the ${window} usage reserve of ${stopAtRemainingPercent}% remaining.`
                  : `Paused because the ${window} usage reserve can no longer be verified.`,
              });
              return;
            }
          }
          yield* Effect.sleep("2 seconds");
          if (++ticks % 30 === 0 && stops.get(runId) === stop) yield* refresh;
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (stops.get(runId) === stop) stops.delete(runId);
          }),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.forkIn(scope),
      );
    }
    return { ...initial, ...stops.get(runId) };
  });
}
