import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import {
  browserAddress,
  canStopThreadServer,
  recentPreviewUrls,
  updatePreviewHistory,
  typedLoopbackUrl,
  configuredLoopbackUrls,
  loopbackUrlForDevice,
  threadServerOpening,
  watchesThreadServers,
} from "./browserTabs";

it("only searches explicit address submissions and never offers a search as a local server", () => {
  const settings = {
    browserSearchEngine: "custom",
    browserCustomSearchUrl: "http://localhost:3000/?q=%s",
  } as const;
  expect(browserAddress("test & go", settings)).toBe("http://localhost:3000/?q=test%20%26%20go");
  expect(typedLoopbackUrl("test & go")).toBeNull();
  expect(typedLoopbackUrl("localhost:3000/docs")).toBe("http://localhost:3000/docs");
  expect(browserAddress("localhost:3000/docs", settings)).toBe("http://localhost:3000/docs");
  expect(browserAddress("javascript:alert(1)", settings)).toBeNull();
  expect(typedLoopbackUrl("https://example.com")).toBeNull();
});

it("probes a loopback resource once and keeps the first script's fragment for navigation", () => {
  expect(
    configuredLoopbackUrls(
      [
        "http://0.0.0.0:4100/app#first",
        "http://localhost:4100/app#second",
        "https://example.org",
        "javascript:void(0)",
      ].map((previewUrl) => ({ previewUrl })),
    ),
  ).toEqual(["http://localhost:4100/app#first"]);
});

it("only offers stop for a process owned by this thread on supported hosts", () => {
  const threadId = ThreadId.make("current");
  const server: DiscoveredLocalServer = {
    host: "localhost",
    port: 3000,
    pid: 10,
    processName: "node",
    url: "http://localhost:3000/",
    terminal: { threadId, terminalId: "term" },
  };
  expect(canStopThreadServer(server, threadId, true)).toBe(true);
  expect(
    canStopThreadServer({ ...server, terminal: null, agent: { threadId } }, threadId, true),
  ).toBe(true);
  expect(canStopThreadServer(server, threadId, undefined)).toBe(false);
  expect(canStopThreadServer(server, threadId, false)).toBe(false);
  expect(canStopThreadServer(server, ThreadId.make("other"), true)).toBe(false);
  expect(canStopThreadServer({ ...server, pid: null }, threadId, true)).toBe(false);
  expect(canStopThreadServer({ ...server, terminal: null }, threadId, true)).toBe(false);
});

it("reads a thread's servers only while enabled, focused and in front", () => {
  const watching = { enabled: true, focused: true, foreground: true };
  expect(watchesThreadServers(watching)).toBe(true);
  expect(watchesThreadServers({ ...watching, enabled: false })).toBe(false);
  expect(watchesThreadServers({ ...watching, focused: false })).toBe(false);
  expect(watchesThreadServers({ ...watching, foreground: false })).toBe(false);
});

it("opens a thread's server on this device through the tunnel, else in the server browser", () => {
  const both = { tunnelOff: false, serverBrowser: true };
  expect(threadServerOpening("http://0.0.0.0:5173/", both)).toEqual({
    on: "device",
    url: "http://localhost:5173/",
  });
  expect(threadServerOpening("http://localhost:5173/", { ...both, tunnelOff: true })).toEqual({
    on: "browser",
    url: "http://localhost:5173/",
  });
  expect(threadServerOpening("http://192.168.1.4:5173/", both)).toEqual({
    on: "browser",
    url: "http://192.168.1.4:5173/",
  });
  expect(
    threadServerOpening("http://localhost:5173/", { tunnelOff: true, serverBrowser: false }),
  ).toBeNull();
});

it("keeps explicit visits scoped, deduplicated and removable without recording private pages or credentials", () => {
  const project = {
    environmentId: EnvironmentId.make("lab"),
    projectId: ProjectId.make("project"),
  };
  const elsewhere = { ...project, environmentId: EnvironmentId.make("other") };
  const visit = { visit: "https://user:pass@example.org/page", profileId: "default" };
  const history = updatePreviewHistory([], project, visit);
  expect(recentPreviewUrls(history, project)).toEqual(["https://example.org/page"]);
  expect(recentPreviewUrls(history, elsewhere)).toEqual([]);
  expect(updatePreviewHistory(history, project, { ...visit, profileId: "incognito" })).toBe(
    history,
  );
  expect(updatePreviewHistory(history, project, { ...visit, visit: "javascript:alert(1)" })).toBe(
    history,
  );
  expect(updatePreviewHistory(history, project, visit)).toEqual(history);
  const more = updatePreviewHistory(history, elsewhere, visit);
  expect(updatePreviewHistory(more, elsewhere, { remove: "https://example.org/page" })).toEqual(
    history,
  );
});
describe("loopbackUrlForDevice", () => {
  it("opens only the environment's loopback pages on this device", () => {
    expect(loopbackUrlForDevice("http://localhost:5173/app?x=1")).toBe(
      "http://localhost:5173/app?x=1",
    );
    expect(loopbackUrlForDevice("http://127.0.0.1:3000/")).toBe("http://127.0.0.1:3000/");
    expect(loopbackUrlForDevice("http://[::1]:3000/")).toBe("http://[::1]:3000/");
    // The unspecified address would name the phone's own interfaces.
    expect(loopbackUrlForDevice("http://0.0.0.0:3000/")).toBe("http://localhost:3000/");
    expect(loopbackUrlForDevice("http://[::]:3000/")).toBe("http://localhost:3000/");
    expect(loopbackUrlForDevice("https://example.com/")).toBeNull();
    expect(loopbackUrlForDevice("http://192.168.1.5:3000/")).toBeNull();
    expect(loopbackUrlForDevice("file:///tmp/a.html")).toBeNull();
    expect(loopbackUrlForDevice("")).toBeNull();
  });
});
