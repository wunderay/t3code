import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isNewerSyncedClientSetting, type SyncedClientSetting } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  syncedBackgroundImageBytes,
  syncedBackgroundImageHash,
} from "@t3tools/shared/syncedBackgroundImage";

import type { AtomCommandResult } from "./runtime.ts";

type Settings = Readonly<Record<string, unknown>>;

export interface SettingsSyncHost {
  readonly environmentId: EnvironmentId;
  readonly synced: Readonly<Record<string, SyncedClientSetting>>;
}

/** Keys are client setting names as the web client and hosts spell them. */
export interface SettingsSyncInput {
  readonly keys: readonly string[];
  readonly local: Settings;
  readonly defaults: Settings;
  /** When each value this device holds was chosen; a key missing here has never synced. */
  readonly versions: Readonly<Record<string, number>>;
  readonly deviceOnly: readonly string[];
  readonly hosts: readonly SettingsSyncHost[];
  /** A host may hold a value a newer client wrote that this device cannot use. */
  readonly isValid: (key: string, value: unknown) => boolean;
  readonly now: number;
}

export interface SettingsSyncPlan {
  readonly adopt: Record<string, unknown>;
  /** Null when no version changed. */
  readonly versions: Record<string, number> | null;
  readonly writes: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly patch: Record<string, SyncedClientSetting>;
  }>;
}

/**
 * Each setting takes the newest choice among this device and its hosts, and every host missing
 * that choice is sent it. A device that never synced a setting takes the hosts' value; it offers
 * its own only where no host has one and it differs from the default.
 */
export function planSettingsSync(input: SettingsSyncInput): SettingsSyncPlan {
  const deviceOnly = new Set(input.deviceOnly);
  const adopt: Record<string, unknown> = {};
  const versions = { ...input.versions };
  let versionsChanged = false;
  const writes = new Map<EnvironmentId, Record<string, SyncedClientSetting>>();
  for (const key of input.keys) {
    if (deviceOnly.has(key)) continue;
    const version = input.versions[key];
    let winner: SyncedClientSetting | undefined =
      version === undefined ? undefined : { value: input.local[key], updatedAt: version };
    let fromHost = false;
    for (const host of input.hosts) {
      const entry = Object.hasOwn(host.synced, key) ? host.synced[key] : undefined;
      if (entry === undefined || !input.isValid(key, entry.value)) continue;
      if (isNewerSyncedClientSetting(entry, winner)) {
        winner = entry;
        fromHost = true;
      }
    }
    if (winner === undefined) {
      if (Equal.equals(input.local[key], input.defaults[key])) continue;
      winner = { value: input.local[key], updatedAt: input.now };
    }
    if (fromHost && !Equal.equals(winner.value, input.local[key])) adopt[key] = winner.value;
    if (version !== winner.updatedAt) {
      versions[key] = winner.updatedAt;
      versionsChanged = true;
    }
    for (const host of input.hosts) {
      const entry = Object.hasOwn(host.synced, key) ? host.synced[key] : undefined;
      if (entry !== undefined && !isNewerSyncedClientSetting(winner, entry)) continue;
      writes.set(host.environmentId, { ...writes.get(host.environmentId), [key]: winner });
    }
  }
  return {
    adopt,
    versions: versionsChanged ? versions : null,
    writes: [...writes].map(([environmentId, patch]) => ({ environmentId, patch })),
  };
}

/**
 * Stamps the synced settings a person changed on this device, so the change wins everywhere.
 * A stamp is always past the newest one this device knows, so a device whose clock runs
 * ahead cannot undo a later change made on one whose clock runs behind.
 */
export function stampSyncedSettingChanges(input: {
  readonly keys: readonly string[];
  readonly previous: Settings;
  readonly next: Settings;
  readonly versions: Readonly<Record<string, number>>;
  readonly deviceOnly: readonly string[];
  readonly now: number;
}): Record<string, number> | null {
  let versions: Record<string, number> | null = null;
  for (const key of input.keys) {
    if (input.deviceOnly.includes(key) || Equal.equals(input.previous[key], input.next[key])) {
      continue;
    }
    versions ??= { ...input.versions };
    const known = input.versions[key];
    versions[key] = known === undefined ? input.now : Math.max(input.now, known + 1);
  }
  // An agent's sidebar layout can reach a device late: it is as new as its set, not its arrival,
  // so it never replaces a layout the person chose elsewhere meanwhile.
  const setAt = Date.parse(String(input.next.sidebarRowLayoutSetAt));
  if (
    versions !== null &&
    versions.sidebarRowLayoutSetAt !== input.versions.sidebarRowLayoutSetAt &&
    Number.isFinite(setAt)
  ) {
    versions.sidebarRowLayoutSetAt = setAt;
    if (!input.deviceOnly.includes("sidebarRowLayout")) versions.sidebarRowLayout = setAt;
  }
  return versions;
}

/** Back to synced, a setting forgets its version so it takes the value the other devices chose. */
export function deviceOnlyChange(
  current: {
    readonly deviceOnlySettings: readonly string[];
    readonly syncedSettingVersions: Readonly<Record<string, number>>;
  },
  keys: readonly string[],
  deviceOnly: boolean,
) {
  const others = current.deviceOnlySettings.filter((key) => !keys.includes(key));
  return {
    deviceOnlySettings: deviceOnly ? [...others, ...keys] : others,
    syncedSettingVersions: deviceOnly
      ? current.syncedSettingVersions
      : Object.fromEntries(
          Object.entries(current.syncedSettingVersions).filter(([key]) => !keys.includes(key)),
        ),
  };
}

export interface SettingsSyncRunnerHost extends SettingsSyncHost {
  /** Changes on every reconnect, so a host that restarted is sent the device's choices again. */
  readonly generation: number;
  /**
   * Whether this connection may change the host's settings. Only such hosts hold the
   * person's own preferences: a guest link must never bring in another person's.
   */
  readonly mayConfigure: boolean;
  /**
   * Whether the person opted this host in on this device. Changing a host's settings does not
   * make it theirs alone, so no host takes part until they say so.
   */
  readonly syncEnabled: boolean;
}

/** A write the host keeps refusing is not sent again until the patch or connection changes. */
const MAX_WRITE_ATTEMPTS = 3;

/**
 * Returns the pass to run whenever the settings or the hosts change; it settles when done.
 * Host values are adopted first; this device's choices go out on the next pass, planned from
 * the saved settings. A host is sent each patch until it takes it, at most three times.
 */
export function makeSettingsSyncRunner<S>(io: {
  /** Null while the settings are still loading. */
  readonly read: () => S | null;
  readonly hosts: () => readonly SettingsSyncRunnerHost[];
  readonly plan: (settings: S, hosts: readonly SettingsSyncHost[]) => SettingsSyncPlan;
  /**
   * Saves what `plan` adopts, planned again against the settings as saved. Never rejects;
   * a failed save leaves `read` returning the same settings.
   */
  readonly adopt: (hosts: readonly SettingsSyncHost[]) => Promise<unknown>;
  /**
   * Resolves whether the host took the patch, or "refused" when this session is outside the
   * host's settings sync group: nothing more goes to it until it reconnects. Never rejects.
   */
  readonly write: (
    environmentId: EnvironmentId,
    patch: Record<string, SyncedClientSetting>,
  ) => Promise<boolean | "refused">;
}): () => Promise<void> {
  // An older host takes the patch but drops the field; it would be sent it on every change.
  const acknowledged = new Map<string, string>();
  const inFlight = new Map<string, string>();
  const failedWrites = new Map<string, number>();
  const refused = new Set<string>();
  let adopting = false;
  // A save that failed is not tried again until the settings or the hosts' values change.
  let failedAdoption: { readonly settings: S; readonly plan: string } | null = null;
  const sync = async (): Promise<void> => {
    const settings = io.read();
    if (adopting || settings === null) return;
    const hosts = io
      .hosts()
      .filter(
        (host) =>
          host.mayConfigure &&
          host.syncEnabled &&
          !refused.has(`${host.environmentId}\n${host.generation}`),
      );
    if (hosts.length === 0) return;
    const plan = io.plan(settings, hosts);
    if (plan.versions !== null || Object.keys(plan.adopt).length > 0) {
      const planned = JSON.stringify([plan.adopt, plan.versions]);
      if (failedAdoption?.settings === settings && failedAdoption.plan === planned) return;
      adopting = true;
      try {
        await io.adopt(hosts);
      } finally {
        adopting = false;
      }
      if (io.read() === settings) {
        failedAdoption = { settings, plan: planned };
        return;
      }
      failedAdoption = null;
      return sync();
    }
    for (const { environmentId, patch } of plan.writes) {
      const generation = hosts.find((host) => host.environmentId === environmentId)?.generation;
      const connection = `${environmentId}\n${generation}`;
      const payload = JSON.stringify(patch);
      const attempt = `${connection}\n${payload}`;
      if (
        acknowledged.get(connection) === payload ||
        inFlight.get(connection) === payload ||
        (failedWrites.get(attempt) ?? 0) >= MAX_WRITE_ATTEMPTS
      ) {
        continue;
      }
      inFlight.set(connection, payload);
      void io.write(environmentId, patch).then((written) => {
        if (inFlight.get(connection) === payload) inFlight.delete(connection);
        if (written === "refused") refused.add(connection);
        else if (written) acknowledged.set(connection, payload);
        else failedWrites.set(attempt, (failedWrites.get(attempt) ?? 0) + 1);
      });
    }
  };
  return sync;
}

/** A sync call's outcome: "refused" when the host keeps this session out of its sync group. */
export function syncCallOutcome(result: AtomCommandResult<unknown, unknown>): boolean | "refused" {
  if (result._tag === "Success") return true;
  const failure = Cause.findErrorOption(result.cause);
  return Option.isSome(failure) &&
    Predicate.isTagged(failure.value, "EnvironmentAuthorizationError")
    ? "refused"
    : false;
}

/** The synced setting whose image travels on its own, named by a hash in the setting's value. */
export const SYNCED_IMAGE_SETTING_KEY = "backgroundImage";

/** The image hash a synced background value names, or null for none. */
export function syncedImageHash(value: unknown): string | null {
  return Predicate.isObject(value) && typeof value.hash === "string" ? value.hash : null;
}

/** The size a synced background value gives for its image, or null when it gives none. */
function syncedImageBytes(value: unknown): number | null {
  return Predicate.isObject(value) && typeof value.bytes === "number" ? value.bytes : null;
}

/**
 * Sends a synced settings patch. When it names an image the host lacks, the person is asked
 * first and the image goes before the patch, so a host never holds a hash it cannot hand out.
 * Resolves whether the host took both; false when the person kept the image to this device,
 * "refused" when the host keeps this session out of its settings sync group.
 */
export async function sendSyncedSettings(
  io: {
    /** This device's image for a hash, or null when it has none. */
    readonly image: (hash: string) => string | null | Promise<string | null>;
    /** Whether the host already holds the image with this hash. */
    readonly stored: (hash: string) => Promise<boolean | "refused">;
    /** Whether the person lets this image go to their hosts. */
    readonly confirmUpload: (image: string) => Promise<boolean>;
    /** Stores the image on the host; resolves the hash it saved it under, or null. */
    readonly upload: (image: string) => Promise<string | null>;
    readonly update: (patch: Record<string, SyncedClientSetting>) => Promise<boolean | "refused">;
  },
  patch: Record<string, SyncedClientSetting>,
): Promise<boolean | "refused"> {
  const hash = syncedImageHash(patch[SYNCED_IMAGE_SETTING_KEY]?.value);
  const stored = hash === null || (await io.stored(hash));
  if (stored === "refused") return stored;
  if (hash !== null && !stored) {
    const image = await io.image(hash);
    if (image === null || !(await io.confirmUpload(image))) return false;
    if ((await io.upload(image)) !== hash) return false;
  }
  return io.update(patch);
}

/** What this device decided about other devices' backgrounds. */
export interface SyncedImageConsent {
  /** False once the person said not to ask again. */
  readonly confirmDownload: boolean;
  /** Hashes the person agreed to download. */
  readonly accepted: ReadonlySet<string>;
  /** The hash the person declined, so it is not offered again. */
  readonly declined: string;
  readonly hasImage: (hash: string) => boolean;
}

/**
 * Plans a pass in which a host's background whose image this device lacks waits for the person:
 * until they agree, the device keeps its own background and the rest syncs as usual.
 * `offer` is the background to ask about, or null when there is nothing new to ask.
 */
function planSyncWithImageConsent(
  input: SettingsSyncInput,
  consent: SyncedImageConsent,
): {
  readonly plan: SettingsSyncPlan;
  readonly offer: { readonly hash: string; readonly bytes: number | null } | null;
} {
  const plan = planSettingsSync(input);
  const value = plan.adopt[SYNCED_IMAGE_SETTING_KEY];
  const hash = syncedImageHash(value);
  if (
    hash === null ||
    !consent.confirmDownload ||
    consent.accepted.has(hash) ||
    consent.hasImage(hash)
  ) {
    return { plan, offer: null };
  }
  return {
    plan: planSettingsSync({
      ...input,
      deviceOnly: [...input.deviceOnly, SYNCED_IMAGE_SETTING_KEY],
    }),
    offer: hash === consent.declined ? null : { hash, bytes: syncedImageBytes(value) },
  };
}

/** Fetches an image by hash from a host whose synced setting names it; null when none has it. */
export async function receiveSyncedImage(
  hosts: readonly SettingsSyncHost[],
  hash: string,
  get: (environmentId: EnvironmentId, hash: string) => Promise<string | null>,
): Promise<string | null> {
  for (const host of hosts) {
    const entry = Object.hasOwn(host.synced, SYNCED_IMAGE_SETTING_KEY)
      ? host.synced[SYNCED_IMAGE_SETTING_KEY]
      : undefined;
    if (syncedImageHash(entry?.value) !== hash) continue;
    const image = await get(host.environmentId, hash);
    if (image !== null) return image;
  }
  return null;
}

export interface ImageSyncAnswer {
  readonly accept: boolean;
  readonly dontAskAgain: boolean;
}

/** What an answer changes in this device's settings; `deviceOnly` keeps backgrounds here. */
export interface ImageSyncChoice {
  readonly confirmUpload?: false;
  readonly confirmDownload?: false;
  readonly declinedHash?: string;
  readonly deviceOnly: boolean;
}

/**
 * Asks the person before a background moves between this device and its hosts, once per image.
 * `ask` resolves null when nobody can be asked; the question then comes again later.
 */
export function makeImageSyncConsent(io: {
  readonly ask: (
    kind: "upload" | "download",
    bytes: number | null,
  ) => Promise<ImageSyncAnswer | null>;
  readonly save: (choice: ImageSyncChoice) => void;
  /** Runs sync again once a download is agreed to. */
  readonly rerun: () => void;
}) {
  // Backgrounds agreed to in this session, the one being asked about, and one question per upload.
  const accepted = new Set<string>();
  let offered: string | null = null;
  const uploads = new Map<string, Promise<boolean>>();

  const offerDownload = async (offer: { hash: string; bytes: number | null }) => {
    const answer = await io.ask("download", offer.bytes);
    if (answer === null) {
      offered = null;
      return;
    }
    if (answer.accept) {
      accepted.add(offer.hash);
      if (answer.dontAskAgain) io.save({ confirmDownload: false, deviceOnly: false });
      io.rerun();
    } else {
      // Declining with "don't ask again" keeps this device's backgrounds its own.
      io.save({ declinedHash: offer.hash, deviceOnly: answer.dontAskAgain });
    }
  };

  return {
    plan(
      input: SettingsSyncInput,
      consent: Omit<SyncedImageConsent, "accepted">,
    ): SettingsSyncPlan {
      const { plan, offer } = planSyncWithImageConsent(input, { ...consent, accepted });
      if (offer !== null && offer.hash !== offered) {
        offered = offer.hash;
        void offerDownload(offer);
      }
      return plan;
    },
    /** Whether this device's background may go to the hosts; declining keeps it on this device. */
    confirmUpload(image: string, confirm: boolean): Promise<boolean> {
      if (!confirm) return Promise.resolve(true);
      const hash = syncedBackgroundImageHash(image);
      const known = uploads.get(hash);
      if (known !== undefined) return known;
      const answer = io.ask("upload", syncedBackgroundImageBytes(image)).then((answer) => {
        if (answer === null) {
          uploads.delete(hash);
          return false;
        }
        if (!answer.accept || answer.dontAskAgain) {
          io.save({
            ...(answer.dontAskAgain ? { confirmUpload: false as const } : {}),
            deviceOnly: !answer.accept,
          });
        }
        return answer.accept;
      });
      uploads.set(hash, answer);
      return answer;
    },
  };
}
