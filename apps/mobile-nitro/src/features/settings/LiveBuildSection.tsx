import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { liveBuildView } from "@t3tools/client-runtime/state/liveBuilds";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, TextBlock } from "./controls.tsx";

/** Which build of T3 Code a machine runs, once one replaced the installed version. */
export function LiveBuildSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const allowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const status = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.liveBuild(environmentId)),
    () => null,
  );
  const [refused, setRefused] = useState(false);
  const view = allowed && status !== null ? liveBuildView(status, m) : null;
  if (view === null) return null;
  const { rollback, oldThreads } = view;

  const goBack = async () => {
    setRefused(false);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.rollbackLiveBuild,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    setRefused(result._tag === "Failure");
  };

  return (
    <>
      <GroupedSection title={m(msg("Live build"))}>
        <TextBlock title={view.title} lines={[view.origin, view.progress, view.finishing]} />
        {refused ? <TextBlock tone="danger" lines={[view.refused]} /> : null}
        {rollback === null ? null : (
          <ActionRow
            icon="arrow.uturn.backward"
            title={rollback.label}
            disabled={rollback.disabled}
            onPress={() => void goBack()}
          />
        )}
      </GroupedSection>
      {oldThreads.ids.length === 0 ? null : (
        <GroupedSection title={oldThreads.title} footer={oldThreads.note}>
          {oldThreads.ids.map((threadId) => (
            <OldThread key={threadId} environmentId={environmentId} threadId={threadId} />
          ))}
        </GroupedSection>
      )}
    </>
  );
}

function OldThread(props: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) {
  const { environmentId, threadId } = props;
  const shell = useAtomValue(
    environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
  );
  return (
    <GroupedRow
      title={shell?.title ?? threadId}
      chevron
      onPress={() => openAppLink({ kind: "thread", environmentId, threadId })}
    />
  );
}
