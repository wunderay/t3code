import type {
  OtlpEndpointCheckResult,
  ServerObservability,
  ServerSignalProcessResult,
} from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

/** The periods web's diagnostics offer, with the bucket each is summed in. */
export const DIAGNOSTICS_HISTORY_WINDOWS = [
  { windowMs: 5 * 60_000, bucketMs: 30_000 },
  { windowMs: 15 * 60_000, bucketMs: 60_000 },
  { windowMs: 30 * 60_000, bucketMs: 2 * 60_000 },
  { windowMs: 60 * 60_000, bucketMs: 5 * 60_000 },
] as const;

export function historyWindowLabel(windowMs: number, resolve: MessageResolver = mSource): string {
  const minutes = Math.round(windowMs / 60_000);
  return minutes < 60
    ? resolve(msg({ context: "diagnostics history period in minutes" })`${{ value: minutes }}m`)
    : resolve(
        msg({
          context: "diagnostics history period in hours",
        })`${{ value: Math.round(minutes / 60) }}h`,
      );
}

/** The busiest moment of a window, from buckets that each hold an average, a peak and memory. */
export function historyPeaks(
  buckets: ReadonlyArray<{
    readonly avgCpuPercent: number;
    readonly maxCpuPercent: number;
    readonly maxRssBytes: number;
  }>,
) {
  if (buckets.length === 0) return null;
  return {
    avgCpuPercent: buckets.reduce((sum, bucket) => sum + bucket.avgCpuPercent, 0) / buckets.length,
    maxCpuPercent: Math.max(...buckets.map((bucket) => bucket.maxCpuPercent)),
    maxRssBytes: Math.max(...buckets.map((bucket) => bucket.maxRssBytes)),
  };
}

export type ProcessSignalOutcome =
  | { readonly kind: "signaled" }
  /** The process is gone or was never the server's: refresh the list, nothing failed. */
  | { readonly kind: "exited" }
  | { readonly kind: "failed"; readonly message: string | undefined };

export function processSignalOutcome(result: ServerSignalProcessResult): ProcessSignalOutcome {
  if (result.signaled) return { kind: "signaled" };
  const message = Option.getOrUndefined(result.message);
  return message?.includes("not a live descendant")
    ? { kind: "exited" }
    : { kind: "failed", message };
}

export const OTLP_SIGNALS = [
  {
    key: "otlpTracesUrl",
    sourceKey: "otlpTracesSource",
    variableKey: "otlpTracesVariable",
    label: msg("Traces endpoint"),
    signal: "traces",
  },
  {
    key: "otlpMetricsUrl",
    sourceKey: "otlpMetricsSource",
    variableKey: "otlpMetricsVariable",
    label: msg("Metrics endpoint"),
    signal: "metrics",
  },
  {
    key: "otlpLogsUrl",
    sourceKey: "otlpLogsSource",
    variableKey: "otlpLogsVariable",
    label: msg("Logs endpoint"),
    signal: "logs",
  },
] as const;

export type OtlpSignalDescriptor = (typeof OTLP_SIGNALS)[number];

export const isHttpUrl = (url: string) => /^https?:\/\/./i.test(url);

/** An endpoint the server took from its environment or the desktop, which settings cannot change. */
export function otlpRunningOverride(
  running: ServerObservability | undefined,
  { key, sourceKey, variableKey }: OtlpSignalDescriptor,
  resolve: MessageResolver = mSource,
) {
  const url = running?.[key];
  const source = running?.[sourceKey];
  if (url === undefined || (source !== "environment" && source !== "bootstrap")) return undefined;
  return {
    url,
    label:
      source === "environment"
        ? resolve(msg("Set by environment"))
        : resolve(msg("Set by desktop")),
    variable: running?.[variableKey],
  };
}

export interface OtlpEndpointCheck {
  readonly url: string;
  /** Null while the check runs; "failed" when the server could not be asked. */
  readonly result: OtlpEndpointCheckResult | "failed" | null;
}

/** As on web, every endpoint that runs or is saved starts out being checked. */
export function initialOtlpChecks(
  saved: Readonly<Record<OtlpSignalDescriptor["key"], string>>,
  running: ServerObservability | undefined,
): Partial<Record<OtlpSignalDescriptor["key"], OtlpEndpointCheck>> {
  return Object.fromEntries(
    OTLP_SIGNALS.flatMap((descriptor) => {
      const url = otlpRunningOverride(running, descriptor)?.url ?? saved[descriptor.key];
      return isHttpUrl(url) ? [[descriptor.key, { url, result: null }]] : [];
    }),
  );
}

export function otlpEndpointStatus(
  url: string,
  check: OtlpEndpointCheck | undefined,
  resolve: MessageResolver = mSource,
): { readonly label: string; readonly tone: "muted" | "pending" | "ok" | "danger" } {
  if (url === "")
    return { label: resolve(msg({ context: "export disabled" })`Off`), tone: "muted" };
  if (check?.url !== url) return { label: resolve(msg("Not checked")), tone: "muted" };
  const { result } = check;
  if (result === null) return { label: resolve(msg("Checking…")), tone: "pending" };
  if (result === "failed") return { label: resolve(msg("Could not check")), tone: "danger" };
  switch (result._tag) {
    case "Accepted":
      return {
        label: resolve(msg`Connected · ${{ ms: Math.round(result.latencyMs) }} ms`),
        tone: "ok",
      };
    case "Rejected":
      return { label: resolve(msg`Rejected · HTTP ${{ status: result.status }}`), tone: "danger" };
    case "Unreachable":
      return {
        label: result.timedOut ? resolve(msg("Timed out")) : resolve(msg("Unreachable")),
        tone: "danger",
      };
  }
}
