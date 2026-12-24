import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_BROWSER_PROFILE_ID, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom } from "../../state/preferences";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { previewSucceeded } from "./PreviewControls";

/** Opens a URL as a server browser tab in the saved default profile; null after a reported failure. */
export function useOpenServerBrowserTab(environmentId: EnvironmentId) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const report = useAtomCommand(previewEnvironment.reportProfiles, { reportFailure: false });
  const open = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  return async (threadId: ThreadId, url: string) => {
    if (!AsyncResult.isSuccess(preferences)) return null;
    const saved = preferences.value.browserProfilesByEnvironment?.[environmentId];
    if (saved && !previewSucceeded(await report({ environmentId, input: saved }))) return null;
    const result = await open({
      environmentId,
      input: {
        threadId,
        url,
        runtime: "server",
        profileId: saved?.defaultProfileId ?? DEFAULT_BROWSER_PROFILE_ID,
      },
    });
    return previewSucceeded(result) ? result.value : null;
  };
}
