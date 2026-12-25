import {
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { runStream } from "@t3tools/client-runtime/rpc";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  linkEnvironmentToCloudWithPreference,
  readEnvironmentCloudLinkState,
  unlinkEnvironmentFromCloud,
  updateEnvironmentCloudPreferences,
} from "./linkEnvironment";

export const environmentCloudLinkState = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:cloud:environment-link-state",
  execute: (_input: null) => readEnvironmentCloudLinkState(),
});

// Serial per environment, as on web: a preference write must not interleave with an unlink.
const cloudLinkScheduler = createAtomCommandScheduler();
const cloudLinkConcurrency = {
  mode: "serial" as const,
  key: (target: { readonly environmentId: EnvironmentId }) => target.environmentId,
};

export const checkTunnelReachability = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:cloud:check-reachability",
  execute: (_input: null) =>
    executeConnectedEnvironmentHttpRequest({
      group: "connect",
      method: "POST",
      url: (urls) => urls.checkReachability(),
      timeoutMs: 60_000,
      request: ({ client, headers }) => client.checkReachability({ headers }),
    }),
});

export const checkRelayClient = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:cloud:check-relay-client",
  tag: WS_METHODS.cloudGetRelayClientStatus,
});

export const installRelayClient = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:cloud:install-relay-client",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (_input: null) => Stream.runLast(runStream(WS_METHODS.cloudInstallRelayClient, {})),
});

export const linkManagedTunnel = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:cloud:link-tunnel",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (input: { readonly clerkToken: string; readonly liveActivitiesEnabled: boolean }) =>
    linkEnvironmentToCloudWithPreference({ ...input, managedTunnelsEnabled: true }),
});

export const updateEnvironmentCloudPreferencesCommand = createEnvironmentCommand(
  connectionAtomRuntime,
  {
    label: "mobile:cloud:update-environment-preferences",
    scheduler: cloudLinkScheduler,
    concurrency: cloudLinkConcurrency,
    execute: (input: {
      readonly publishAgentActivity: boolean;
      readonly holdWebhooksWhileOffline?: boolean;
    }) => updateEnvironmentCloudPreferences(input),
  },
);

export const unlinkEnvironmentFromCloudCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:cloud:unlink-environment",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (input: { readonly clerkToken: string | null }) => unlinkEnvironmentFromCloud(input),
});
