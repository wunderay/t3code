import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  isDefaultSettingsSyncMember,
  isSettingsSyncMember,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import type { ServerClientSessionRecord } from "~/environments/primary";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Switch } from "../ui/switch";

/**
 * Lets a member of the host's settings sync group bring another client in or out. Only members
 * see it; the host's own app and T3 Connect devices are always in.
 */
export function SettingsSyncMemberSwitch({
  environmentId,
  clientSession,
  viewer,
}: {
  readonly environmentId: EnvironmentId;
  readonly clientSession: ServerClientSessionRecord;
  readonly viewer: ServerClientSessionRecord;
}) {
  const gt = useGT();
  const settingsSyncSessionIds = useEnvironmentSettings(
    environmentId,
    (settings) => settings.settingsSyncSessionIds,
  );
  const setMember = useAtomCommand(serverEnvironment.setSettingsSyncMember);
  const group = { settingsSyncSessionIds };
  if (
    !isSettingsSyncMember(viewer, group) ||
    !clientSession.scopes.includes(AuthSettingsWriteScope)
  ) {
    return null;
  }
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {gt`Include in my settings sync`}
      <Switch
        checked={isSettingsSyncMember(clientSession, group)}
        disabled={isDefaultSettingsSyncMember(clientSession.subject) || clientSession.current}
        onCheckedChange={(included) =>
          void setMember({
            environmentId,
            input: { sessionId: clientSession.sessionId, included },
          })
        }
      />
    </label>
  );
}
