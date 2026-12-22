import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function KeepAliveSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const bridge = window.desktopBridge;
  const [enabled, setEnabled] = useState(() => bridge?.getKeepAlive() ?? false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!bridge) return null;

  const toggle = (next: boolean) => {
    setIsUpdating(true);
    setError(null);
    bridge.setKeepAlive(next).then(
      () => {
        setEnabled(next);
        setIsUpdating(false);
      },
      (cause: unknown) => {
        setError(
          cause instanceof Error
            ? (thrownErrorMessage(cause, m) ?? cause.message)
            : gt`Couldn't change this setting.`,
        );
        setIsUpdating(false);
      },
    );
  };

  return (
    <SettingsRow
      {...searchableSetting("keep-alive")}
      description={
        error ??
        gt`Keeps T3 Code and its server running after you close the window, and restarts them if they crash or exit. On Windows and macOS, T3 Code also opens when you sign in. Quit T3 Code to stop it.`
      }
      control={
        <Switch
          checked={enabled}
          disabled={isUpdating}
          onCheckedChange={toggle}
          aria-label={gt`Keep T3 Code running`}
        />
      }
    />
  );
}
