import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadCloudRun } from "@t3tools/contracts/cloudSession";
import { useGT } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "./useSettings";

/** The cloud environment a thread runs in, a setting of the machine that starts it there. */
export function useThreadCloudRun(environmentId: EnvironmentId, threadId: ThreadId) {
  const gt = useGT();
  const current = useEnvironmentSettings(
    environmentId,
    (settings) => settings.threadCloudRuns[threadId] ?? null,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const setCloudRun = (run: ThreadCloudRun | null) =>
    updateSettings(
      { threadCloudRuns: { [threadId]: run } },
      {
        onFailed: () =>
          toastManager.add({ type: "error", title: gt`Could not change where this thread runs` }),
      },
    );
  return { current, setCloudRun };
}
