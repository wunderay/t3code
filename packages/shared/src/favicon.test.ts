import { describe, expect, it } from "@effect/vitest";
import { faviconUrlForOrigin, toolActivityFaviconUrl } from "./favicon.ts";
import { DEFAULT_PRIVACY_PREFERENCES, setPrivacyPreferences } from "./privacy.ts";

it("can restore external icons without restoring remote media", () => {
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES, externalIcons: true });
  try {
    // Only the public hostname and size, never the port, path or query.
    expect(faviconUrlForOrigin("https://github.com:8443/pingdotgg/t3code?private=query", 64)).toBe(
      "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&nfrp=2&url=http%3A%2F%2Fgithub.com&size=64",
    );
  } finally {
    setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES });
  }
});

describe("private local favicons", () => {
  it.each([
    "https://github.com/repo",
    "https://customer.example/private?token=x",
    "http://localhost:3000",
    null,
  ])("does not disclose a rendered URL %s", (url) => {
    expect(faviconUrlForOrigin(url)).toBeNull();
  });
  it("does not fetch provider-supplied or themed external icons", () => {
    for (const appearance of ["light", "dark"] as const) {
      expect(
        toolActivityFaviconUrl(
          {
            pageUrl: "https://github.com/repo",
            faviconUrl: "https://example.com/pixel?secret=x",
            faviconUrlDark: "https://example.com/dark",
          },
          appearance,
        ),
      ).toBeNull();
    }
  });
});
