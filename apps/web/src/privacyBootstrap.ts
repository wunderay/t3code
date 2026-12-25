import type { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import { DEFAULT_PRIVACY_PREFERENCES, setPrivacyPreferences } from "@t3tools/shared/privacy";

// A meta policy can only be tightened after startup. Include saved T3 asset routes
// before chat mounts, without allowing arbitrary media from the same servers.
async function desktopAssetSources(): Promise<string[]> {
  try {
    const raw = await window.desktopBridge?.getConnectionCatalog();
    if (!raw) return [];
    const catalog = JSON.parse(raw) as ConnectionCatalogDocument;
    if (catalog.schemaVersion !== 1) return [];
    const sources = new Set<string>();
    const inactive = new Set([
      ...(catalog.disabledEnvironmentIds ?? []),
      ...(catalog.removedEnvironmentIds ?? []),
    ]);
    for (const profile of catalog.profiles) {
      if (profile._tag !== "BearerConnectionProfile" || inactive.has(profile.environmentId))
        continue;
      const { environmentId, connectionId } = profile;
      if (
        typeof environmentId !== "string" ||
        !environmentId ||
        typeof connectionId !== "string" ||
        !connectionId
      )
        continue;
      const paired = catalog.targets.some(
        (t) =>
          t._tag === "BearerConnectionTarget" &&
          t.environmentId === environmentId &&
          t.connectionId === connectionId,
      );
      if (!paired) continue;
      if (
        profile.learned &&
        !catalog.lastConnectedRoutes?.some(
          (r) => r.environmentId === environmentId && r.routeId === connectionId,
        )
      )
        continue;
      const url = URL.parse(profile.httpBaseUrl);
      // URL accepts wildcards and punctuation that have special meaning in CSP.
      if (!url || url.username || url.password || !/^https?:$/.test(url.protocol)) continue;
      if (/^[a-z0-9.-]+$/i.test(url.hostname)) sources.add(`${url.origin}/api/assets/`);
    }
    return [...sources];
  } catch {
    return [];
  }
}

export async function loadPrivacyPreferences(): Promise<void> {
  const preferences = { ...DEFAULT_PRIVACY_PREFERENCES };
  const backend = window.desktopBridge
    ?.getLocalEnvironmentBootstraps()
    .find((entry) => entry.id === "primary")?.httpBaseUrl;
  try {
    const response = await fetch(new URL("/api/privacy", backend ?? window.location.href), {
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const value: unknown = await response.json();
      if (value !== null && typeof value === "object") {
        for (const key of Object.keys(preferences) as Array<keyof typeof preferences>) {
          preferences[key] = (value as Record<string, unknown>)[key] === true;
        }
      }
    }
  } catch {
    // Failed bootstrap keeps optional outbound requests disabled.
  }
  setPrivacyPreferences(preferences);
  if (!preferences.remoteMedia) {
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    const origins = "'self' data: blob: http://127.0.0.1:* http://localhost:* http://[::1]:*";
    const backendOrigin = backend ? new URL(backend).origin : "";
    const media = [origins, backendOrigin, ...(await desktopAssetSources())].join(" ");
    const images = preferences.externalIcons ? "'self' data: blob: http: https:" : media;
    policy.content = `img-src ${images}; media-src ${media}`;
    document.head.append(policy);
  }
}
