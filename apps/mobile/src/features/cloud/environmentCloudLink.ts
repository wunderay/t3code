import {
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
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
