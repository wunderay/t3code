import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT } from "gt-react";
import { useState } from "react";

import { desktopAutoUpdateAtom, getDesktopAutoUpdateBridge } from "~/state/desktopAutoUpdate";
import { useEnvironmentQuery } from "~/state/query";
import { m } from "../../i18n/messages";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** The desktop app's automatic updates switch; hidden in shells that predate it. */
export function AutoUpdateSettingsRow({ managed }: { managed: string | undefined }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const bridge = getDesktopAutoUpdateBridge();
  const query = useEnvironmentQuery(bridge ? desktopAutoUpdateAtom : null);
  const [pending, setPending] = useState(false);

  const enabled = query.data;
  if (!bridge || enabled === null || enabled === undefined) return null;

  const change = (next: boolean) => {
    setPending(true);
    void bridge
      .setAutoUpdate(next)
      .then(query.refresh)
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not change automatic updates")),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, m) ?? error.message)
                : m(msg("Something went wrong.")),
          }),
        );
      })
      .finally(() => setPending(false));
  };

  return (
    <SettingsRow
      {...searchableSetting("auto-update")}
      description={
        <T>
          Download new releases in the background and install them when no agent is running and you
          have been away for 5 minutes, or when you quit T3 Code.
        </T>
      }
      managed={managed}
      control={
        <Switch
          checked={enabled}
          disabled={pending || managed !== undefined}
          onCheckedChange={change}
          aria-label={gt`Automatic updates`}
        />
      }
    />
  );
}
