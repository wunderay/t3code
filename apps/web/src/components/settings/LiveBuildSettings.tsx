import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { liveBuildView } from "@t3tools/client-runtime/state/liveBuilds";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { useQuietThreadShellSelector } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { type RepairStatus, useRepairStatus } from "../maintenance/repairStatus";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

/** Which build of T3 Code each selected machine runs, once one replaced the installed version. */
export function LiveBuildSettings() {
  const { connectedEnvironments } = useSettingsScope();
  const allowed = useEnvironmentsWithScope(connectedEnvironments, AuthTerminalOperateScope);
  return connectedEnvironments
    .filter(({ environmentId }) => allowed.has(environmentId))
    .map(({ environmentId, label }) => (
      <EnvironmentLiveBuild key={environmentId} environmentId={environmentId} label={label} />
    ));
}

function EnvironmentLiveBuild(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId } = props;
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const status = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.liveBuild(environmentId)),
    () => null,
  );
  const rollback = useAtomCommand(serverEnvironment.rollbackLiveBuild, { reportFailure: false });
  return (
    status && (
      <LiveBuildSection
        {...props}
        status={status}
        rollback={() => rollback({ environmentId, input: {} })}
      >
        {isPrimary && status.running !== null ? <DesktopAppPart /> : null}
      </LiveBuildSection>
    )
  );
}

function DesktopAppPart() {
  const liveBuild = useRepairStatus()?.liveBuild;
  return liveBuild ? <DesktopAppRows {...liveBuild} /> : null;
}

/** What of the running build the desktop app itself does not run. */
export function DesktopAppRows(props: NonNullable<NonNullable<RepairStatus>["liveBuild"]>) {
  const gt = useGT();
  const { problem, fixed } = props;
  return (
    <>
      {problem !== null && (
        <SettingsRow
          title={gt`The desktop app's menus and actions are still the installed ones`}
          description={problem}
        />
      )}
      {fixed.length > 0 && (
        <SettingsRow
          title={gt`Some changes need an install`}
          description={gt`The desktop app keeps its installed version of these until you install your build and restart. Everything else runs now.`}
        >
          <ul className="max-h-40 overflow-y-auto py-2 font-mono text-xs">
            {fixed.map((part) => (
              <li key={part} className="break-all">
                {part}
              </li>
            ))}
          </ul>
        </SettingsRow>
      )}
    </>
  );
}

export function LiveBuildSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: LiveBuildStatus;
  readonly rollback: () => Promise<AtomCommandResult<void, unknown>>;
  readonly children?: ReactNode;
}) {
  const { environmentId, label, status, rollback } = props;
  const gt = useGT();
  const m = useMessages();
  const [refusal, setRefusal] = useState<string | null>(null);
  const view = liveBuildView(status, m);
  if (view === null) return null;
  const { oldThreads } = view;

  const goBack = async () => {
    setRefusal(null);
    const result = await rollback();
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    setRefusal(thrownErrorMessage(squashAtomCommandFailure(result), m) ?? view.refused);
  };

  return (
    <SettingsSection
      id={`live-build-${environmentId}`}
      title={gt`Live build on ${{ environment: label }}`}
    >
      <SettingsRow
        title={view.title}
        description={view.origin ?? undefined}
        status={refusal ?? view.progress}
        control={
          view.rollback && (
            <Button
              size="sm"
              variant="outline"
              disabled={view.rollback.disabled}
              onClick={() => void goBack()}
            >
              {view.rollback.label}
            </Button>
          )
        }
      />
      {oldThreads.ids.length > 0 ? (
        <SettingsRow title={oldThreads.title} description={oldThreads.note}>
          <ul className="py-2 text-sm">
            {oldThreads.ids.map((threadId) => (
              <OldThread key={threadId} environmentId={environmentId} threadId={threadId} />
            ))}
          </ul>
        </SettingsRow>
      ) : null}
      {view.finishing === null ? null : <SettingsRow title={view.finishing} />}
      {props.children}
    </SettingsSection>
  );
}

function OldThread(props: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) {
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const title = useQuietThreadShellSelector(ref, (shell) => shell?.title) ?? props.threadId;
  return (
    <li>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(ref)}
        className="block truncate py-1 underline underline-offset-2"
      >
        {title}
      </Link>
    </li>
  );
}
