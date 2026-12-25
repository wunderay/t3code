import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { redactServerSettingsForClient, type SettingsClient } from "./serverSettings.ts";
import { requireSyncMember, syncGroupWith } from "./settingsSyncGroup.ts";

// Two people who may both change this host's settings; only A is in its settings sync group.
const a: SettingsClient = {
  secretReferences: true,
  syncSession: { sessionId: "a-phone", subject: "one-time-token" },
};
const b: SettingsClient = {
  secretReferences: true,
  syncSession: { sessionId: "b-laptop", subject: "one-time-token" },
};
const desktop: SettingsClient = {
  secretReferences: true,
  syncSession: { sessionId: "host-app", subject: "desktop-bootstrap" },
};
const prompt = { value: "Spell my name Aoife", updatedAt: 5 };
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  syncedClientSettings: { speechPostProcessingPrompt: prompt },
  settingsSyncSessionIds: ["a-phone"],
};

it.effect("keeps one person's synced settings and image from another who may change settings", () =>
  Effect.gen(function* () {
    assert.deepEqual(redactServerSettingsForClient(settings, a).syncedClientSettings, {
      speechPostProcessingPrompt: prompt,
    });
    assert.deepEqual(redactServerSettingsForClient(settings, b).syncedClientSettings, {});

    // B can reach neither the image nor the synced writes; A can.
    yield* requireSyncMember(a, settings);
    const refused = yield* Effect.flip(requireSyncMember(b, settings));
    assert.equal(refused._tag, "EnvironmentAuthorizationError");
  }),
);

it.effect("lets a member add another session, and the host's own app is in from the start", () =>
  Effect.gen(function* () {
    yield* requireSyncMember(desktop, DEFAULT_SERVER_SETTINGS);
    const added = {
      ...settings,
      settingsSyncSessionIds: syncGroupWith(settings, "b-laptop", true),
    };
    yield* requireSyncMember(b, added);
    assert.deepEqual(syncGroupWith(added, "b-laptop", true), ["a-phone", "b-laptop"]);
    assert.deepEqual(syncGroupWith(added, "a-phone", false), ["b-laptop"]);
    // Without settings:write a session is never in the group, whatever the list says.
    const reader: SettingsClient = { secretReferences: true };
    assert.equal(
      (yield* Effect.flip(requireSyncMember(reader, added)))._tag,
      "EnvironmentAuthorizationError",
    );
  }),
);
