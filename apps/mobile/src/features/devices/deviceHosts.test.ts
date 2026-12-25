import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { describe, expect, it } from "vite-plus/test";
import { deviceHostDraft, hostPatch } from "./deviceHosts";

describe("remote device hosts", () => {
  const host = {
    kind: "eas",
    id: "one",
    label: "Cloud",
    accessToken: "redacted",
    maxSessionMinutes: 30,
    idleMinutes: 10,
    maxConcurrentSessions: 2,
  } as const;
  it("keeps a saved credential on edits, clears it only on request and preserves other hosts", () => {
    const other = { ...host, id: "two" };
    const settings = { deviceHosts: [], simlockDeviceHosts: [], easDeviceHosts: [other, host] };
    const renamed = { ...host, label: "New name" };
    expect(hostPatch(settings, deviceHostDraft(renamed, null, settings)!, false)).toEqual({
      easDeviceHosts: [other, renamed],
    });
    expect(deviceHostDraft(host, "", settings)).toMatchObject({ accessToken: "" });
    expect(hostPatch(settings, host, true)).toEqual({ easDeviceHosts: [other] });
  });
  it("keeps the latest credential when another client updates it while the name is edited", () => {
    const latest = { provider: SecretProviderId.make("vault"), reference: "current" };
    const pool = {
      kind: "simlock",
      id: "pool",
      label: "Pool",
      agentToken: "redacted",
      gatewayUrl: "https://gateway",
      maxLeases: 2,
      maxLeaseMinutes: 60,
    } as const;
    const current = {
      easDeviceHosts: [{ ...host, accessToken: latest }],
      simlockDeviceHosts: [{ ...pool, agentToken: latest }],
    };
    expect(deviceHostDraft({ ...host, label: "Renamed" }, null, current)).toMatchObject({
      accessToken: latest,
    });
    expect(deviceHostDraft({ ...pool, label: "Renamed" }, null, current)).toMatchObject({
      agentToken: latest,
    });
    expect(deviceHostDraft({ ...pool, gatewayUrl: "https://other" }, null, current)).toMatchObject({
      agentToken: "",
    });
    expect(deviceHostDraft(pool, "", current)).toMatchObject({ agentToken: "" });
  });
  it("rejects idle limits that can outlast a paid session and SSH options in a host name", () => {
    const settings = { easDeviceHosts: [], simlockDeviceHosts: [] };
    expect(deviceHostDraft({ ...host, idleMinutes: 30 }, null, settings)).toBeNull();
    expect(
      deviceHostDraft({ kind: "ssh", id: "two", label: "Remote", target: "-v" }, null, settings),
    ).toBeNull();
  });
});
