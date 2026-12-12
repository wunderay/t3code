import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  OTLP_SIGNALS,
  historyPeaks,
  initialOtlpChecks,
  otlpEndpointStatus,
  otlpRunningOverride,
  processSignalOutcome,
} from "./server-diagnostics";

describe("processSignalOutcome", () => {
  const result = (signaled: boolean, message?: string) => ({
    pid: 42,
    signal: "SIGINT" as const,
    signaled,
    message: Option.fromNullishOr(message),
  });

  it("reads a process that is no longer the server's as gone, not as a failure", () => {
    expect(processSignalOutcome(result(true))).toEqual({ kind: "signaled" });
    expect(processSignalOutcome(result(false, "pid 42 is not a live descendant"))).toEqual({
      kind: "exited",
    });
    expect(processSignalOutcome(result(false, "EPERM"))).toEqual({
      kind: "failed",
      message: "EPERM",
    });
  });
});

describe("historyPeaks", () => {
  it("averages the averages and keeps the highest peak and memory", () => {
    expect(historyPeaks([])).toBeNull();
    expect(
      historyPeaks([
        { avgCpuPercent: 10, maxCpuPercent: 30, maxRssBytes: 200 },
        { avgCpuPercent: 20, maxCpuPercent: 25, maxRssBytes: 500 },
      ]),
    ).toEqual({ avgCpuPercent: 15, maxCpuPercent: 30, maxRssBytes: 500 });
  });
});

describe("OTLP endpoints", () => {
  const traces = OTLP_SIGNALS[0];

  it("shows a check only for the URL it checked", () => {
    const url = "http://localhost:4318/v1/traces";
    expect(otlpEndpointStatus("", undefined).label).toBe("Off");
    expect(otlpEndpointStatus(url, { url: "http://other", result: null }).label).toBe(
      "Not checked",
    );
    expect(otlpEndpointStatus(url, { url, result: null }).tone).toBe("pending");
    expect(otlpEndpointStatus(url, { url, result: "failed" })).toEqual({
      label: "Could not check",
      tone: "danger",
    });
    expect(otlpEndpointStatus(url, { url, result: { _tag: "Rejected", status: 404 } })).toEqual({
      label: "Rejected · HTTP 404",
      tone: "danger",
    });
  });

  it("names an endpoint the environment sets, which settings cannot change", () => {
    const running = {
      logsDirectoryPath: "/logs",
      localTracingEnabled: true,
      otlpTracesEnabled: true,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    };
    expect(
      otlpRunningOverride(
        { ...running, otlpTracesUrl: "http://a", otlpTracesSource: "settings" },
        traces,
      ),
    ).toBeUndefined();
    expect(
      otlpRunningOverride(
        {
          ...running,
          otlpTracesUrl: "http://a",
          otlpTracesSource: "environment",
          otlpTracesVariable: "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
        },
        traces,
      ),
    ).toEqual({
      url: "http://a",
      label: "Set by environment",
      variable: "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
    });
  });
  it("checks each endpoint that runs or is saved when the page opens", () => {
    expect(
      initialOtlpChecks(
        { otlpTracesUrl: "http://saved", otlpMetricsUrl: "not a url", otlpLogsUrl: "" },
        {
          logsDirectoryPath: "/logs",
          localTracingEnabled: true,
          otlpTracesEnabled: true,
          otlpMetricsEnabled: false,
          otlpLogsEnabled: true,
          otlpLogsUrl: "http://from-env",
          otlpLogsSource: "environment",
        },
      ),
    ).toEqual({
      otlpTracesUrl: { url: "http://saved", result: null },
      otlpLogsUrl: { url: "http://from-env", result: null },
    });
  });
});
