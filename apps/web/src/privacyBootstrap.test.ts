import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  DEFAULT_PRIVACY_PREFERENCES,
  getPrivacyPreferences,
  setPrivacyPreferences,
} from "@t3tools/shared/privacy";
import { loadPrivacyPreferences } from "./privacyBootstrap";

afterEach(() => {
  vi.unstubAllGlobals();
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES });
});

function fixture(value: unknown) {
  const append = vi.fn();
  const fetch = vi.fn().mockResolvedValue(Response.json(value));
  const getConnectionCatalog = vi.fn().mockResolvedValue(null);
  vi.stubGlobal("window", {
    location: new URL("http://app.example/"),
    desktopBridge: {
      getConnectionCatalog,
      getLocalEnvironmentBootstraps: () => [
        { id: "primary", httpBaseUrl: "http://127.0.0.1:3773" },
      ],
    },
  });
  vi.stubGlobal("document", {
    head: { append },
    createElement: () => ({ httpEquiv: "", content: "" }),
  });
  vi.stubGlobal("fetch", fetch);
  return { append, fetch, getConnectionCatalog };
}

it("loads only known Boolean preferences before optional services and uses no credential", async () => {
  const { append, fetch } = fixture({
    diagnosticExports: true,
    codexReporting: true,
    unexpected: "private",
    connect: "true",
  });
  await loadPrivacyPreferences();
  expect(getPrivacyPreferences()).toEqual({
    ...DEFAULT_PRIVACY_PREFERENCES,
    diagnosticExports: true,
    codexReporting: true,
  });
  expect(fetch.mock.calls[0]?.[0].href).toBe("http://127.0.0.1:3773/api/privacy");
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit", cache: "no-store" });
  expect(append).toHaveBeenCalledOnce();
  expect(append.mock.calls[0]?.[0].content).toContain("img-src 'self' data: blob:");
});

it("allows icons independently while keeping media confinement", async () => {
  const { append } = fixture({ externalIcons: true, remoteMedia: false });
  await loadPrivacyPreferences();
  const policy = append.mock.calls[0]?.[0].content as string;
  expect(policy.split(";")[0]).toContain("http: https:");
  expect(policy.split(";")[1]).not.toContain("http: https:");
  expect(getPrivacyPreferences().remoteMedia).toBe(false);
});

it("allows remote media without turning on optional icons", async () => {
  const { append, getConnectionCatalog } = fixture({ remoteMedia: true });
  await loadPrivacyPreferences();
  expect(append).not.toHaveBeenCalled();
  expect(getConnectionCatalog).not.toHaveBeenCalled();
  expect(getPrivacyPreferences().externalIcons).toBe(false);
});

function catalog(schemaVersion = 1) {
  const profiles = Object.entries({
    paired: "https://paired.example:4430",
    direct: "http://direct.example",
    disabled: "https://disabled.example",
    wildcard: "https://*.example",
    removed: "https://removed.example",
    learned: "https://learned.example",
    unused: "https://unused.example",
    credentials: "https://user@private.example",
    nested: "blob:https://nested.example/id",
    invalid: "invalid",
    "": "https://incomplete.example",
    orphan: "https://orphan.example",
  }).map(([id, httpBaseUrl]) => ({
    _tag: "BearerConnectionProfile",
    connectionId: id,
    environmentId: id,
    learned: id === "learned" || id === "unused",
    httpBaseUrl,
  }));
  return JSON.stringify({
    schemaVersion,
    profiles,
    targets: profiles
      .filter((p) => p.connectionId !== "orphan")
      .map(({ connectionId, environmentId }) => ({
        _tag: "BearerConnectionTarget",
        connectionId,
        environmentId,
      })),
    disabledEnvironmentIds: ["disabled"],
    removedEnvironmentIds: ["removed"],
    lastConnectedRoutes: [{ environmentId: "learned", routeId: "learned" }],
  });
}

it("allows only paired asset paths in both desktop media directives", async () => {
  const { append, getConnectionCatalog } = fixture({});
  getConnectionCatalog.mockResolvedValue(catalog());
  await loadPrivacyPreferences();
  const policy = append.mock.calls[0]?.[0].content as string;
  const local =
    "'self' data: blob: http://127.0.0.1:* http://localhost:* http://[::1]:* http://127.0.0.1:3773";
  const sources = `${local} https://paired.example:4430/api/assets/ http://direct.example/api/assets/ https://learned.example/api/assets/`;
  expect(policy).toBe(`img-src ${sources}; media-src ${sources}`);
  expect(getPrivacyPreferences().remoteMedia).toBe(false);
});

it.each(["{", catalog(2)])("keeps media local with unreadable catalog %#", async (raw) => {
  const { append, getConnectionCatalog } = fixture({});
  getConnectionCatalog.mockResolvedValue(raw);
  await loadPrivacyPreferences();
  const policy = append.mock.calls[0]?.[0].content as string;
  expect(policy).toContain("media-src 'self' data: blob:");
  expect(policy).not.toContain(".example");
});

it("keeps optional requests off if preference loading fails", async () => {
  const { fetch, append, getConnectionCatalog } = fixture({});
  fetch.mockRejectedValue(new Error("offline"));
  getConnectionCatalog.mockRejectedValue(new Error("unavailable"));
  await loadPrivacyPreferences();
  expect(getPrivacyPreferences()).toEqual(DEFAULT_PRIVACY_PREFERENCES);
  expect(append).toHaveBeenCalledOnce();
});
