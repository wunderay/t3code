import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isDefaultSettingsSyncMember, isSettingsSyncMember } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import type { AccessClientSession } from "@t3tools/client-runtime/environment-access";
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
  pairedAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly clientSession: AccessClientSession;
  readonly viewer: AccessClientSession;
  readonly pairedAt?: string | undefined;
}) {
  const gt = useGT();
  const settingsSyncSessionIds = useEnvironmentSettings(
    environmentId,
    (settings) => settings.settingsSyncSessionIds,
  );
  const canSetMember = useAtomValue(
    serverEnvironment.setSettingsSyncMember.permissionAtom(environmentId),
  );
  const setMember = useAtomCommand(serverEnvironment.setSettingsSyncMember);
  const group = { settingsSyncSessionIds };
  if (
    !canSetMember ||
    !isSettingsSyncMember(viewer, group) ||
    !clientSession.scopes.includes(AuthSettingsWriteScope)
  ) {
    return null;
  }
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>
        {gt`Include in my settings sync`}
        {pairedAt ? <> · {gt`Paired ${{ date: pairedAt }}`}</> : null}
      </span>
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
