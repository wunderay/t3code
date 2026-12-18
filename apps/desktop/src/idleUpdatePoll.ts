import * as IpcChannels from "./ipc/channels.ts";

export function idleUpdatePoll(
  invoke: (channel: string, version?: string) => Promise<unknown>,
  focused: () => boolean,
  now: () => number,
) {
  let checking = false;
  let retryAfter = 0;
  return async () => {
    if (checking) return;
    checking = true;
    try {
      const state = (await invoke(IpcChannels.UPDATE_GET_STATE_CHANNEL)) as {
        enabled: boolean;
        status: string;
        errorContext?: string;
        canRetry?: boolean;
        downloadedVersion?: string;
      };
      const version =
        state.enabled && state.status === "downloaded" && (!state.errorContext || state.canRetry)
          ? state.downloadedVersion
          : undefined;
      const ready = await invoke("t3:idle-update", version);
      if (focused() || now() < retryAfter) return;
      // Only a release already downloaded is installed here: downloads stay with DesktopUpdates.
      if (ready && version) {
        retryAfter = now() + 300000;
        await invoke(IpcChannels.UPDATE_INSTALL_CHANNEL, version);
      }
    } catch {
      // A later poll retries transient transport and install failures.
    } finally {
      checking = false;
    }
  };
}
