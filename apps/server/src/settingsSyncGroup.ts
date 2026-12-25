import { AuthSettingsWriteScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";

import { isSyncMember, type SettingsClient } from "./serverSettings.ts";

/** Refuses a session outside the host's settings sync group. */
export function requireSyncMember(
  client: SettingsClient,
  settings: ServerSettings,
): Effect.Effect<void, EnvironmentAuthorizationError> {
  return isSyncMember(client, settings)
    ? Effect.void
    : Effect.fail(
        new EnvironmentAuthorizationError({
          message:
            "This session is not in the host's settings sync group. A member can add it under Sharing & access.",
          requiredScope: AuthSettingsWriteScope,
        }),
      );
}

/** The members added by hand once `sessionId` is in or out. Default members stay in either way. */
export function syncGroupWith(
  settings: ServerSettings,
  sessionId: string,
  included: boolean,
): ReadonlyArray<string> {
  const others = settings.settingsSyncSessionIds.filter((id) => id !== sessionId);
  return included ? [...others, sessionId] : others;
}
