import { DEFAULT_PRIVACY_PREFERENCES, setPrivacyPreferences } from "@t3tools/shared/privacy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  getClientLabs,
  getClientTelemetryTier,
  hasCloudPublicConfig,
  relayTracingConsent,
  setClientLabsReader,
  setClientTelemetryTier,
  resolveCloudPublicConfig,
  resolveRelayTracingConfig,
} from "./publicConfig.ts";

it("privacy mode prevents optional cloud activation and tracing despite baked configuration", () => {
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES });
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example");
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_URL", "https://traces.example.test");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_DATASET", "fixture");
  vi.stubEnv("VITE_RELAY_OTLP_TRACES_TOKEN", "fixture");
  setClientTelemetryTier("full");
  setClientLabsReader(() => ["boringSidebarEnabled"]);
  expect(getClientTelemetryTier()).toBe("off");
  expect(getClientLabs()).toEqual([]);
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, productAnalytics: true });
  expect(getClientTelemetryTier()).toBe("full");
  expect(getClientLabs()).toEqual(["boringSidebarEnabled"]);
  setClientTelemetryTier("off");
  expect(getClientTelemetryTier()).toBe("off");
  expect(getClientLabs()).toEqual([]);
  expect(hasCloudPublicConfig()).toBe(false);
  expect(resolveRelayTracingConfig()).toBeNull();
});

it("allows relay traces only while diagnostics and the device level both allow them", () => {
  setClientTelemetryTier("full");
  expect(getClientTelemetryTier()).toBe("off");
  const interval = relayTracingConsent.current();
  expect(interval).not.toBeNull();
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, productAnalytics: true });
  expect(relayTracingConsent.current()).toBeNull();
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, diagnosticExports: true });
  expect(relayTracingConsent.current()).not.toBe(interval);
  setClientTelemetryTier("off");
  expect(relayTracingConsent.current()).toBeNull();
});

beforeEach(() => {
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, connect: true, diagnosticExports: true });
});

afterEach(() => {
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES });
  setClientTelemetryTier(null);
  setClientLabsReader(() => []);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hasCloudPublicConfig", () => {
  it("uses desktop defaults only when the frontend has no Connect deployment", () => {
    const connectConfig = {
      clerkPublishableKey: `pk_live_${btoa("clerk.example.com$")}`,
      clerkJwtTemplate: "desktop",
      relayUrl: "https://relay.example.com",
    };
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "");
    vi.stubGlobal("window", { desktopBridge: {} });
    expect(hasCloudPublicConfig()).toBe(false);

    vi.stubGlobal("window", { desktopBridge: { connectConfig } });
    expect(resolveCloudPublicConfig()).toMatchObject(connectConfig);
    expect(hasCloudPublicConfig()).toBe(true);

    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://self-hosted.example.test");
    expect(hasCloudPublicConfig()).toBe(false);
    expect(resolveCloudPublicConfig().clerkPublishableKey).toBeNull();

    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_self_hosted");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "self-hosted");
    expect(resolveCloudPublicConfig()).toMatchObject({
      clerkPublishableKey: "pk_test_self_hosted",
      clerkJwtTemplate: "self-hosted",
      relayUrl: "https://self-hosted.example.test",
    });
  });

  it("rejects an insecure relay URL", () => {
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "http://relay.example.test");

    expect(hasCloudPublicConfig()).toBe(false);
  });

  describe("browser origins", () => {
    it("allows relay traces only while diagnostics and the device level both allow them", () => {
      setClientTelemetryTier("full");
      expect(getClientTelemetryTier()).toBe("off");
      const interval = relayTracingConsent.current();
      expect(interval).not.toBeNull();
      setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, productAnalytics: true });
      expect(relayTracingConsent.current()).toBeNull();
      setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, diagnosticExports: true });
      expect(relayTracingConsent.current()).not.toBe(interval);
      setClientTelemetryTier("off");
      expect(relayTracingConsent.current()).toBeNull();
    });

    beforeEach(() => {
      vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa("clerk.example.com$")}`);
      vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
      vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
    });

    it.each(["https://example.com", "https://nightly.app.example.com:443"])(
      "enables production auth on the configured root and subdomains: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect(hasCloudPublicConfig()).toBe(true);
      },
    );

    it.each(["http://localhost:3773", "https://machine.example.ts.net"])(
      "disables production auth on private browser origins: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect(hasCloudPublicConfig()).toBe(false);
      },
    );

    it("keeps production keys available in the Electron auth shell", () => {
      vi.stubGlobal("window", { location: new URL("file:///app/index.html"), desktopBridge: {} });

      expect(hasCloudPublicConfig()).toBe(true);
    });
  });
});
