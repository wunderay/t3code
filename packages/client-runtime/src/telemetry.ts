import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSetTelemetryTierInput, ServerTelemetryStatus } from "@t3tools/contracts/server";
import { isTelemetryTierBelow, type TelemetryTier } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, type M } from "gt-i18n";

import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { runAtomCommand, type AtomCommand } from "./state/runtime.ts";
import type { ServerConfigProjection } from "./state/serverConfigProjection.ts";

const LEVELS = [
  {
    tier: "off",
    label: msg({ context: "telemetry level" })`Off`,
    description: msg("Sends no usage data, error reports or diagnostics."),
  },
  {
    tier: "minimal",
    label: msg({ context: "telemetry level" })`Minimal`,
    description: msg("Sends basic usage data, such as the providers and models you use."),
  },
  {
    tier: "full",
    label: msg({ context: "telemetry level" })`Full`,
    description: msg("Also sends error reports, performance data and custom model names."),
  },
] as const;

interface TelemetryHost {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: ServerTelemetryStatus;
  readonly writable: boolean;
  readonly updatedAt: string | undefined;
  readonly productAnalytics: boolean;
}

export interface TelemetryReview {
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
}

function maySet(host: TelemetryHost, tier: TelemetryTier) {
  return (
    host.writable &&
    host.status.lockedBy === undefined &&
    !(host.status.paused && isTelemetryTierBelow(host.status.configuredTier, tier))
  );
}

export function telemetryOptions(host: TelemetryHost, m: M) {
  const { status } = host;
  const footer =
    status.lockedBy !== undefined
      ? status.lockDetail
        ? m(msg`Locked by ${{ source: status.lockDetail }}`)
        : m(msg("Locked"))
      : !host.writable
        ? m(msg("Read-only"))
        : status.paused
          ? m(msg("Paused until its login shell answers"))
          : undefined;
  return {
    footer,
    rows: LEVELS.map(({ tier, label, description }) => ({
      tier,
      label: m(label),
      description: m(description),
      selected: tier === status.effectiveTier,
      disabled: !maySet(host, tier),
    })),
  };
}

/** A direct choice on one host. Never syncs preferences or writes the client's own privacy choices. */
export function createHostTelemetry(input: {
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
  readonly projectionAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ServerConfigProjection, unknown>>;
  readonly command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: ServerSetTelemetryTierInput },
    ServerTelemetryStatus,
    unknown
  > & {
    readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  };
}) {
  const hostAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): TelemetryHost | null => {
      const presentation = get(input.presentationAtom(environmentId));
      if (
        !presentation?.entry.enabled ||
        presentation.entry.serverUpdateRequired ||
        presentation.entry.target.environmentId !== environmentId ||
        presentation.connection.phase !== "connected"
      ) {
        return null;
      }
      const projection = get(input.projectionAtom(environmentId));
      if (
        !AsyncResult.isSuccess(projection) ||
        projection.waiting ||
        projection.value.source !== "live"
      ) {
        return null;
      }
      const { environment, settings, observability } = projection.value.config;
      const status = observability.telemetry;
      // A status update can arrive separately from the saved tier. Never review a mixed snapshot.
      if (
        environment.environmentId !== environmentId ||
        environment.capabilities.telemetryTiers !== true ||
        !status ||
        status.configuredTier !== settings.telemetryTier
      ) {
        return null;
      }
      return {
        environmentId,
        label: presentation.entry.target.label,
        status,
        updatedAt: settings.telemetryTierUpdatedAt,
        // A stock host has no fork privacy field. Its decoded default is not a lock.
        productAnalytics: settings.privacy.productAnalytics,
        writable: get(input.command.permissionAtom(environmentId)),
      };
    }),
  );
  async function choose(
    registry: AtomRegistry.AtomRegistry,
    shown: TelemetryHost,
    tier: TelemetryTier,
    confirm: (review: TelemetryReview) => Promise<boolean>,
    m: M,
  ): Promise<"unchanged" | "saved" | "failed"> {
    const { environmentId, status } = shown;
    if (tier === status.configuredTier || !maySet(shown, tier)) return "unchanged";
    // Never act on the screen's old snapshot. A round trip back to the same tier
    // still has a new timestamp. A fork privacy change may also be awaiting restart.
    const matches = () => {
      const current = registry.get(hostAtom(environmentId));
      return (
        current !== null &&
        maySet(current, tier) &&
        current.label === shown.label &&
        current.updatedAt === shown.updatedAt &&
        current.status.configuredTier === status.configuredTier &&
        current.productAnalytics === shown.productAnalytics
      );
    };
    if (!matches()) return "failed";
    const raise = isTelemetryTierBelow(status.configuredTier, tier);
    const updatedAt = DateTime.formatIso(DateTime.nowUnsafe());
    if (raise) {
      const level = m(LEVELS.find((row) => row.tier === tier)!.label);
      const details = LEVELS.filter(
        (row) => row.tier !== "off" && !isTelemetryTierBelow(tier, row.tier),
      );
      const reviewed = await confirm({
        title: m(msg`Use ${{ level }} telemetry?`),
        message: [
          m(msg`Applies to: ${{ names: shown.label }}.`),
          ...details.map((row) => m(row.description)),
        ].join("\n\n"),
        confirmText: m(msg`Use ${{ level }}`),
      });
      if (!reviewed) return "unchanged";
      if (!matches()) return "failed";
    }
    const result = await runAtomCommand(
      registry,
      input.command,
      {
        environmentId,
        input: { tier, updatedAt, ...(raise ? { raise: true } : {}) },
      },
      { reportFailure: false },
    );
    // A host can refuse a stale increase and return its unchanged setting as a successful reply.
    return result._tag === "Success" && result.value.configuredTier === tier ? "saved" : "failed";
  }
  return { hostAtom, choose };
}
