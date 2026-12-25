import {
  type PreviewSessionSnapshot,
  type DiscoveredLocalServer,
  CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS,
  PREVIEW_URL_MAX_LENGTH,
} from "@t3tools/contracts/preview";
import {
  isLoopbackHost,
  normalizeHistoryUrl,
  BROWSER_HISTORY_MAX_ENTRIES_PER_PROJECT,
  BROWSER_HISTORY_MAX_PROJECTS,
  resolveAddressBarInput,
  resolveSearchUrlTemplate,
  normalizePreviewUrl,
} from "@t3tools/shared/preview";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import { DEFAULT_BROWSER_SEARCH_ENGINE } from "@t3tools/contracts/settings";
import type { Preferences } from "../../persistence/mobile-preferences";

type Recents = NonNullable<Preferences["browserRecents"]>;

export function recentPreviewUrls(recents: Recents = [], project: ScopedProjectRef) {
  return (
    recents.find(
      (item) =>
        item.environmentId === project.environmentId && item.projectId === project.projectId,
    )?.urls ?? []
  );
}

export type PreviewHistoryChange =
  | { remove: string }
  | { visit: string; profileId: string | undefined };

export function updatePreviewHistory(
  recents: Recents = [],
  project: ScopedProjectRef,
  change: PreviewHistoryChange,
): Recents {
  if ("visit" in change && change.profileId === INCOGNITO_BROWSER_PROFILE_ID) return recents;
  const url = normalizeHistoryUrl("visit" in change ? change.visit : change.remove);
  if (!url) return recents;
  const urls = recentPreviewUrls(recents, project).filter((item) => item !== url);
  if ("visit" in change) urls.unshift(url);
  const next = recents.filter(
    (item) => item.environmentId !== project.environmentId || item.projectId !== project.projectId,
  );
  if (urls.length)
    next.unshift({ ...project, urls: urls.slice(0, BROWSER_HISTORY_MAX_ENTRIES_PER_PROJECT) });
  return next.slice(0, BROWSER_HISTORY_MAX_PROJECTS);
}

export function browserAddress(value: string, preferences: Preferences): string | null {
  try {
    return resolveAddressBarInput(
      value,
      resolveSearchUrlTemplate({
        browserSearchEngine: preferences.browserSearchEngine ?? DEFAULT_BROWSER_SEARCH_ENGINE,
        browserCustomSearchUrl: preferences.browserCustomSearchUrl ?? "",
      }),
    );
  } catch {
    return null;
  }
}

export function typedLoopbackUrl(value: string): string | null {
  try {
    return loopbackUrlForDevice(normalizePreviewUrl(value));
  } catch {
    return null;
  }
}

export function configuredLoopbackUrls(scripts: readonly Pick<ProjectScript, "previewUrl">[]) {
  const urls = new Map<string, string>();
  for (const { previewUrl } of scripts) {
    if (!previewUrl || previewUrl.length > PREVIEW_URL_MAX_LENGTH) continue;
    const url = loopbackUrlForDevice(previewUrl);
    if (!url || url.length > PREVIEW_URL_MAX_LENGTH) continue;
    const resource = url.split("#")[0]!;
    if (!urls.has(resource)) urls.set(resource, url);
    if (urls.size >= CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS) break;
  }
  return [...urls.values()];
}

/** Started by the thread's terminals or agent. */
export function isThreadServer(server: DiscoveredLocalServer, threadId: ThreadId) {
  return server.terminal?.threadId === threadId || server.agent?.threadId === threadId;
}

export function canStopThreadServer(
  server: DiscoveredLocalServer,
  threadId: ThreadId,
  supportsStop: boolean | undefined,
) {
  return supportsStop === true && server.pid !== null && isThreadServer(server, threadId);
}

/** Thread screens read the server list only while focused and in front: the server polls ports for every reader. */
export function watchesThreadServers(state: {
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly foreground: boolean;
}) {
  return state.enabled && state.focused && state.foreground;
}

/** Opens on this device through the preview tunnel where it can, else in the server browser. */
export function threadServerOpening(
  serverUrl: string,
  options: { readonly tunnelOff: boolean; readonly serverBrowser: boolean },
): { readonly on: "device" | "browser"; readonly url: string } | null {
  const local = options.tunnelOff ? null : loopbackUrlForDevice(serverUrl);
  if (local !== null) return { on: "device", url: local };
  return options.serverBrowser ? { on: "browser", url: serverUrl } : null;
}

export function latestBrowserTab(tabs: ReadonlyArray<PreviewSessionSnapshot>) {
  return tabs.reduce<PreviewSessionSnapshot | null>(
    (latest, tab) => (latest === null || tab.updatedAt > latest.updatedAt ? tab : latest),
    null,
  );
}

export function browserTabUrl(tab: PreviewSessionSnapshot) {
  return tab.navStatus._tag === "Idle" ? "" : tab.navStatus.url;
}

export function browserTabTitle(tab: PreviewSessionSnapshot, resolve: MessageResolver = mSource) {
  if (tab.navStatus._tag === "Idle") return resolve(msg("New tab"));
  if (tab.navStatus.title.trim()) return tab.navStatus.title;
  try {
    return new URL(tab.navStatus.url).host || tab.navStatus.url;
  } catch {
    return tab.navStatus.url;
  }
}

/** The tab's URL for this device's tunnelled webview, when it is one of the environment's loopback pages. */
export function loopbackUrlForDevice(value: string): string | null {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return null;
    // The unspecified address would name this device's own interfaces, so use localhost instead.
    if (url.hostname === "0.0.0.0" || url.hostname === "[::]") url.hostname = "localhost";
    if (!isLoopbackHost(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** The address a local preview loads for `value`: an http(s) URL, or null when it is anything else. */
export function localPreviewUrlForDevice(value: string): string | null {
  const loopback = loopbackUrlForDevice(value);
  if (loopback !== null) return loopback;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}
