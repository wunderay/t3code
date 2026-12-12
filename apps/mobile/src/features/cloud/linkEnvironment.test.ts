import { beforeEach, vi } from "vite-plus/test";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId } from "@t3tools/contracts";
import { RelayMobileClientId } from "@t3tools/contracts/relay";
import {
  EnvironmentSupervisor,
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient, type RpcSession } from "@t3tools/client-runtime/rpc";
import { HttpClient } from "effect/http";

import * as MobileStorage from "../../persistence/mobile-storage";

import {
  linkEnvironmentToCloudWithPreference,
  readEnvironmentCloudLinkState,
  unlinkEnvironmentFromCloud,
  updateEnvironmentCloudPreferences,
  updateLinkedEnvironmentLiveActivityPreference,
} from "./linkEnvironment";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        relay: {
          url: "https://relay.example.test",
        },
      },
    },
  },
}));

vi.mock("expo-device", () => ({
  deviceType: 1,
  DeviceType: {
    UNKNOWN: 0,
    PHONE: 1,
    TABLET: 2,
    DESKTOP: 3,
    TV: 4,
  },
  osVersion: "18.4.1",
  modelName: "iPhone 15 Pro",
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "ios",
  },
}));

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

const savedConnection = {
  environmentId: EnvironmentId.make("env-1"),
  environmentLabel: "Desktop",
  pairingUrl: "https://desktop.example.test/",
  displayUrl: "https://desktop.example.test/",
  httpBaseUrl: "https://desktop.example.test/",
  wsBaseUrl: "wss://desktop.example.test/ws",
  bearerToken: "local-bearer",
};

const createProofMock = vi.fn(
  (input: { readonly method: string; readonly url: string; readonly accessToken?: string }) =>
    Effect.succeed(`dpop:${input.method}:${input.url}`),
);
const layerTestDpopSigner = Layer.succeed(
  ManagedRelay.ManagedRelayDpopSigner,
  ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("client-proof-key-thumbprint"),
    createProof: (input) => createProofMock(input),
  }),
);

function layerCloudClient() {
  const layerHttpClient = layerRemoteHttpClient((input, init) => globalThis.fetch(input, init));
  return Layer.mergeAll(
    layerHttpClient,
    Layer.succeed(
      MobileStorage.MobileStorage,
      MobileStorage.MobileStorage.of({
        loadOrCreateAgentAwarenessDeviceId: Effect.succeed("device-1"),
        loadOrCreateAnalyticsDeviceId: Effect.succeed("analytics-device-1"),
        loadAgentAwarenessDeviceId: Effect.succeed("device-1"),
        loadAgentAwarenessRegistrationRecord: Effect.succeed(null),
        saveAgentAwarenessRegistrationRecord: () => Effect.void,
        clearAgentAwarenessRegistrationRecord: Effect.void,
        loadRecentThreadShortcuts: Effect.succeed([]),
        saveRecentThreadShortcuts: () => Effect.void,
      }),
    ),
    ManagedRelay.layer({
      relayUrl: "https://relay.example.test",
      clientId: RelayMobileClientId,
    }).pipe(Layer.provideMerge(layerTestDpopSigner), Layer.provide(layerHttpClient)),
  );
}

const withCloudServices = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | HttpClient.HttpClient
    | ManagedRelay.ManagedRelayClient
    | ManagedRelay.ManagedRelayDpopSigner
    | MobileStorage.MobileStorage
  >,
) => effect.pipe(Effect.provide(layerCloudClient()));

const linkedSupervisor = Effect.gen(function* () {
  const target = new PrimaryConnectionTarget({
    environmentId: savedConnection.environmentId,
    label: savedConnection.environmentLabel,
    httpBaseUrl: savedConnection.httpBaseUrl,
    wsBaseUrl: savedConnection.wsBaseUrl,
  });
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.none<RpcSession>()),
    prepared: yield* SubscriptionRef.make(
      Option.some<PreparedConnection>({
        environmentId: savedConnection.environmentId,
        label: savedConnection.environmentLabel,
        httpBaseUrl: savedConnection.httpBaseUrl,
        socketUrl: savedConnection.wsBaseUrl,
        httpAuthorization: { _tag: "Bearer", token: "local-bearer" },
        target,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
});

const onPreparedEnvironment = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | EnvironmentSupervisor.EnvironmentSupervisor
    | HttpClient.HttpClient
    | ManagedRelay.ManagedRelayClient
    | ManagedRelay.ManagedRelayDpopSigner
    | MobileStorage.MobileStorage
  >,
) =>
  Effect.flatMap(linkedSupervisor, (supervisor) =>
    withCloudServices(
      effect.pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor)),
    ),
  );

const linkPreparedEnvironment = (liveActivitiesEnabled: boolean) =>
  onPreparedEnvironment(
    linkEnvironmentToCloudWithPreference({ clerkToken: "clerk-token", liveActivitiesEnabled }),
  );

function validLinkProof() {
  return "signed-environment-link-jwt";
}

function validLinkResponse(environmentId = "env-1") {
  return {
    ok: true,
    environmentId,
    endpoint: {
      httpBaseUrl: "https://desktop.example.test/",
      wsBaseUrl: "wss://desktop.example.test/ws",
      providerKind: "manual",
    },
    endpointRuntime: null,
    relayIssuer: "https://relay.example.test",
    cloudUserId: "user_123",
    environmentCredential: "environment-credential",
    cloudMintPublicKey: "cloud-mint-public-key",
  };
}

function linkStateResponse() {
  return {
    linked: false,
    cloudUserId: null,
    relayUrl: null,
    relayIssuer: null,
    publishAgentActivity: true,
  };
}

function validLinkChallengeResponse() {
  return {
    challenge: "link-challenge",
    expiresAt: "2026-05-25T00:05:00.000Z",
  };
}

function requestBodyText(body: BodyInit | null | undefined): string {
  return body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body ?? "");
}

describe("mobile cloud link environment client", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    createProofMock.mockClear();
  });

  it.effect("skips Live Activity updates when the environment has no prepared connection", () =>
    Effect.gen(function* () {
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: new PrimaryConnectionTarget({
          environmentId: savedConnection.environmentId,
          label: savedConnection.environmentLabel,
          httpBaseUrl: savedConnection.httpBaseUrl,
          wsBaseUrl: savedConnection.wsBaseUrl,
        }),
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(Option.none<RpcSession>()),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const result = yield* updateLinkedEnvironmentLiveActivityPreference(true).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("unexpected HTTP request")),
        ),
      );
      expect(result).toBe("disconnected");
    }),
  );

  it.effect(
    "rejects relay link credentials for a different environment before persisting relay config",
    () =>
      Effect.gen(function* () {
        const fetchMock = vi.fn((url: string | URL) => {
          if (String(url).endsWith("/api/connect/preferences")) {
            return Promise.resolve(Response.json(linkStateResponse()));
          }
          if (String(url).endsWith("/v1/client/environment-link-challenges")) {
            return Promise.resolve(Response.json(validLinkChallengeResponse()));
          }
          if (String(url).endsWith("/api/connect/link-proof")) {
            return Promise.resolve(Response.json(validLinkProof()));
          }
          return Promise.resolve(Response.json(validLinkResponse("env-other")));
        });
        vi.stubGlobal("fetch", fetchMock);

        const error = yield* linkPreparedEnvironment(true).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "CloudEnvironmentLinkError",
          message: "Relay returned credentials for a different environment.",
        });
        expect(fetchMock).toHaveBeenCalledTimes(4);
      }),
  );

  it.effect("rejects relay link credentials for a different managed endpoint provider", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((url: string | URL) => {
        if (String(url).endsWith("/api/connect/preferences")) {
          return Promise.resolve(Response.json(linkStateResponse()));
        }
        if (String(url).endsWith("/v1/client/environment-link-challenges")) {
          return Promise.resolve(Response.json(validLinkChallengeResponse()));
        }
        if (String(url).endsWith("/api/connect/link-proof")) {
          return Promise.resolve(Response.json(validLinkProof()));
        }
        return Promise.resolve(
          Response.json({
            ...validLinkResponse(),
            endpoint: {
              ...validLinkResponse().endpoint,
              providerKind: "cloudflare_tunnel",
            },
          }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      const error = yield* linkPreparedEnvironment(true).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "CloudEnvironmentLinkError",
        message: "Relay returned credentials for a different endpoint provider.",
      });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    }),
  );

  it.effect("preserves disabled Live Activity preferences when linking an environment", () =>
    Effect.gen(function* () {
      const bodies: Array<unknown> = [];
      const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
        if (init?.body) {
          bodies.push(JSON.parse(requestBodyText(init.body)));
        }
        if (String(url).endsWith("/v1/client/environment-link-challenges")) {
          return Promise.resolve(Response.json(validLinkChallengeResponse()));
        }
        if (String(url).endsWith("/api/connect/link-proof")) {
          return Promise.resolve(Response.json(validLinkProof()));
        }
        if (String(url).endsWith("/v1/client/environment-links")) {
          return Promise.resolve(Response.json(validLinkResponse()));
        }
        if (String(url).endsWith("/api/connect/preferences")) {
          return Promise.resolve(Response.json(linkStateResponse()));
        }
        return Promise.resolve(
          Response.json({ ok: true, endpointRuntimeStatus: { status: "configured" } }),
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      yield* linkPreparedEnvironment(false);

      expect(bodies[0]).toEqual({ publishAgentActivity: true });
      expect(bodies[2]).toMatchObject({
        endpoint: {
          httpBaseUrl: "https://desktop.example.test/",
          wsBaseUrl: "wss://desktop.example.test/ws",
          providerKind: "manual",
        },
        origin: {
          localHttpHost: "127.0.0.1",
          localHttpPort: 443,
        },
      });
      expect(bodies[3]).toMatchObject({
        deviceId: "device-1",
        notificationsEnabled: true,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: false,
      });
      expect(bodies[4]).toMatchObject({
        cloudUserId: "user_123",
        environmentCredential: "environment-credential",
      });
    }),
  );

  it.effect("requests a tunnel only on explicit linking and leaves activity publishing alone", () =>
    Effect.gen(function* () {
      const bodies: Array<unknown> = [];
      vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(requestBodyText(init.body)));
        if (String(url).endsWith("/v1/client/environment-link-challenges"))
          return Promise.resolve(Response.json(validLinkChallengeResponse()));
        if (String(url).endsWith("/api/connect/link-proof"))
          return Promise.resolve(Response.json(validLinkProof()));
        if (String(url).endsWith("/v1/client/environment-links")) {
          const link = validLinkResponse();
          return Promise.resolve(
            Response.json({
              ...link,
              endpoint: { ...link.endpoint, providerKind: "cloudflare_tunnel" },
            }),
          );
        }
        return Promise.resolve(
          Response.json({ ok: true, endpointRuntimeStatus: { status: "configured" } }),
        );
      });
      yield* onPreparedEnvironment(
        linkEnvironmentToCloudWithPreference({
          clerkToken: "clerk-token",
          liveActivitiesEnabled: false,
          managedTunnelsEnabled: true,
        }),
      );
      expect(bodies).toMatchObject([
        { managedTunnelsEnabled: true, liveActivitiesEnabled: false },
        { endpoint: { providerKind: "cloudflare_tunnel" } },
        { managedTunnelsEnabled: true, liveActivitiesEnabled: false },
        { cloudUserId: "user_123" },
      ]);
    }),
  );

  it.effect("waits past a slow relay when reading or changing the T3 Connect link", () =>
    Effect.gen(function* () {
      const linked = { ...linkStateResponse(), linked: true, holdWebhooksWhileOffline: true };
      for (const request of [
        readEnvironmentCloudLinkState(),
        updateEnvironmentCloudPreferences({
          publishAgentActivity: true,
          holdWebhooksWhileOffline: true,
        }),
      ]) {
        let answer = (_response: Response) => {};
        let started = () => {};
        const fetching = new Promise<void>((resolve) => {
          started = resolve;
        });
        vi.stubGlobal(
          "fetch",
          vi.fn(() => {
            started();
            return new Promise<Response>((resolve) => {
              answer = resolve;
            });
          }),
        );

        const fiber = yield* onPreparedEnvironment(request).pipe(Effect.forkChild);
        yield* Effect.promise(() => fetching);
        // The environment gives the relay 10 seconds to take a preference change.
        yield* TestClock.adjust("11 seconds");
        answer(Response.json(linked));
        expect(yield* Fiber.join(fiber)).toMatchObject({ holdWebhooksWhileOffline: true });
      }
    }),
  );

  it.effect("unlinks here only, without asking T3 Connect, when signed out", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((_url: string | URL) =>
        Promise.resolve(Response.json({ ok: true, endpointRuntimeStatus: null })),
      );
      vi.stubGlobal("fetch", fetchMock);

      yield* onPreparedEnvironment(unlinkEnvironmentFromCloud({ clerkToken: null }));

      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        "https://desktop.example.test/api/connect/unlink",
      ]);
    }),
  );

  it.effect("unlinks here, then asks T3 Connect to forget the environment", () =>
    Effect.gen(function* () {
      const requests: Array<string> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string | URL, init?: RequestInit) => {
          requests.push(`${init?.method ?? "GET"} ${String(url)}`);
          return Promise.resolve(
            String(url).includes("/v1/")
              ? Response.json({ ok: true })
              : Response.json({ ok: true, endpointRuntimeStatus: null }),
          );
        }),
      );

      yield* onPreparedEnvironment(unlinkEnvironmentFromCloud({ clerkToken: "clerk-token" }));

      expect(requests).toEqual([
        "POST https://desktop.example.test/api/connect/unlink",
        "DELETE https://relay.example.test/v1/client/environment-links/env-1",
      ]);
    }),
  );

  it.effect("says the environment is unlinked here when T3 Connect fails to forget it", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn((url: string | URL) =>
        Promise.resolve(
          String(url).includes("/v1/")
            ? Response.json({ error: "unavailable" }, { status: 503 })
            : Response.json({ ok: true, endpointRuntimeStatus: null }),
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      const error = yield* onPreparedEnvironment(
        unlinkEnvironmentFromCloud({ clerkToken: "clerk-token" }),
      ).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "CloudEnvironmentLinkError",
        message:
          "Unlinked here, but T3 Connect still lists it. Deregister it from your T3 Connect account.",
      });
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        "https://desktop.example.test/api/connect/unlink",
      );
    }),
  );
});
