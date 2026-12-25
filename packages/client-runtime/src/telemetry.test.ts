import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSetTelemetryTierInput, ServerTelemetryStatus } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type TelemetryTier } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionTarget } from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import type { ServerConfigProjection } from "./state/serverConfigProjection.ts";
import { createHostTelemetry, telemetryOptions, type TelemetryReview } from "./telemetry.ts";

const id = EnvironmentId.make("lab");

function projection(
  tier: TelemetryTier,
  options: {
    readonly source?: "cache" | "live";
    readonly status?: Partial<ServerTelemetryStatus>;
    readonly advertised?: boolean;
    readonly updatedAt?: string;
    readonly analytics?: boolean;
  } = {},
) {
  return AsyncResult.success({
    source: options.source ?? "live",
    config: {
      environment: {
        environmentId: id,
        capabilities: { telemetryTiers: options.advertised ?? true },
      },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        telemetryTier: tier,
        telemetryTierUpdatedAt: options.updatedAt,
        privacy: {
          ...DEFAULT_SERVER_SETTINGS.privacy,
          productAnalytics: options.analytics ?? false,
        },
      },
      observability: {
        telemetry: { configuredTier: tier, effectiveTier: tier, ...options.status },
      },
    },
  } as ServerConfigProjection);
}

function setup(returnedTier?: TelemetryTier) {
  const registry = AtomRegistry.make();
  const live = Atom.make(projection("off"));
  const writable = Atom.make(true);
  const presentation = Atom.make<EnvironmentPresentation | null>({
    connection: { phase: "connected", error: null, traceId: null },
    entry: {
      enabled: true,
      target: new BearerConnectionTarget({
        environmentId: id,
        label: "Studio",
        connectionId: "lab",
      }),
      profile: Option.none(),
    },
    serverConfig: null,
    refusedRouteIds: [],
  });
  const writes: {
    readonly environmentId: EnvironmentId;
    readonly input: ServerSetTelemetryTierInput;
  }[] = [];
  const telemetry = createHostTelemetry({
    presentationAtom: () => presentation,
    projectionAtom: () => live,
    command: {
      label: "test",
      permissionAtom: () => writable,
      run: (_, target) =>
        Effect.sync(() => {
          writes.push(target);
          const saved = returnedTier ?? target.input.tier;
          return { configuredTier: saved, effectiveTier: saved };
        }),
    },
  });
  const atom = telemetry.hostAtom(id);
  registry.mount(atom);
  const read = () => registry.get(atom);
  const choose = (tier: TelemetryTier, confirm: (review: TelemetryReview) => Promise<boolean>) =>
    telemetry.choose(registry, read()!, tier, confirm, mSource);
  return { registry, live, writable, presentation, writes, read, choose };
}

describe("per-environment telemetry", () => {
  it("raises a stock host from Off only after review, despite the decoded privacy default", async () => {
    const { registry, choose, writes } = setup();
    try {
      expect(await choose("minimal", async () => false)).toBe("unchanged");
      expect(writes).toEqual([]);
      const outcome = await choose("full", async ({ message }) => {
        expect(message).toContain("Studio");
        expect(message).toContain("providers and models");
        expect(message).toContain("custom model names");
        return true;
      });
      expect(outcome).toBe("saved");
      expect(writes).toEqual([
        { environmentId: id, input: { tier: "full", raise: true, updatedAt: expect.any(String) } },
      ]);
    } finally {
      registry.dispose();
    }
  });

  it("does not let a delayed approval override a later opt-out or a revoked permission", async () => {
    const { registry, live, presentation, writable, choose, writes } = setup();
    try {
      for (const change of [
        () => registry.set(live, projection("off", { analytics: true })),
        () =>
          registry.set(
            live,
            projection("minimal", { analytics: true, updatedAt: "2026-08-17T00:00:00Z" }),
          ),
        () =>
          registry.set(live, projection("minimal", { analytics: true, status: { paused: true } })),
        () =>
          registry.set(
            live,
            projection("minimal", {
              analytics: true,
              status: { lockedBy: "managed_policy", effectiveTier: "off" },
            }),
          ),
        () => registry.set(live, projection("minimal", { analytics: false })),
        () => registry.set(writable, false),
        () => registry.set(presentation, null),
      ]) {
        registry.set(writable, true);
        registry.set(live, projection("minimal", { analytics: true }));
        const outcome = await choose("full", async () => {
          change();
          return true;
        });
        expect(outcome).toBe("failed");
      }
      expect(writes).toEqual([]);
    } finally {
      registry.dispose();
    }
  });

  it("excludes cached, unsupported and mixed snapshots, and shows the locked host's effective tier", async () => {
    const { registry, live, read, choose, writes } = setup();
    try {
      for (const options of [
        { source: "cache" },
        { advertised: false },
        { status: { configuredTier: "minimal" } },
      ] as const) {
        registry.set(live, projection("full", options));
        expect(read()).toBeNull();
      }
      registry.set(
        live,
        projection("full", {
          status: {
            configuredTier: "full",
            effectiveTier: "off",
            lockedBy: "environment",
            lockDetail: "T3CODE_ANALYTICS_ENABLED",
          },
        }),
      );
      const options = telemetryOptions(read()!, mSource);
      expect(options.rows.find((row) => row.selected)?.tier).toBe("off");
      expect(options.rows.every((row) => row.disabled)).toBe(true);
      expect(await choose("minimal", async () => true)).toBe("unchanged");
      expect(writes).toEqual([]);
    } finally {
      registry.dispose();
    }
  });

  it("reports a stale increase the host acknowledged without applying", async () => {
    const { registry, choose } = setup("off");
    try {
      expect(await choose("full", async () => true)).toBe("failed");
    } finally {
      registry.dispose();
    }
  });

  it("can lower a paused host without authority to raise it", async () => {
    const { registry, live, choose, writes } = setup();
    try {
      registry.set(live, projection("minimal", { status: { paused: true } }));
      const unexpectedReview = async () => {
        throw new Error("unexpected review");
      };
      expect(await choose("full", unexpectedReview)).toBe("unchanged");
      expect(await choose("off", unexpectedReview)).toBe("saved");
      expect(writes).toEqual([
        { environmentId: id, input: { tier: "off", updatedAt: expect.any(String) } },
      ]);
    } finally {
      registry.dispose();
    }
  });
});
