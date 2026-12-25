import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { liveBuildView } from "@t3tools/client-runtime/state/liveBuilds";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { SettingsSection } from "./components/SettingsSection";

/** Which build of T3 Code a machine runs, once one replaced the installed version. */
export function LiveBuildSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const status = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.liveBuild(environmentId)),
    () => null,
  );
  const rollback = useAtomCommand(serverEnvironment.rollbackLiveBuild, { reportFailure: false });
  const [refused, setRefused] = useState(false);
  const view = allowed && status !== null ? liveBuildView(status, m) : null;
  if (view === null) return null;
  const { origin, progress, finishing, oldThreads } = view;

  const goBack = async () => {
    setRefused(false);
    const result = await rollback({ environmentId, input: {} });
    setRefused(result._tag === "Failure");
  };

  return (
    <>
      <SettingsSection title={gt`Live build`}>
        <View className="gap-1 p-4">
          <Text className="text-base text-foreground">{view.title}</Text>
          {[origin, progress, finishing].map((line) =>
            line ? (
              <Text key={line} className="text-sm text-foreground-muted">
                {line}
              </Text>
            ) : null,
          )}
          {refused ? (
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {view.refused}
            </Text>
          ) : null}
        </View>
        {view.rollback === null ? null : (
          <ListActionRow
            icon="arrow.uturn.backward"
            label={view.rollback.label}
            disabled={view.rollback.disabled}
            loading={status?.change?.step === "handover"}
            onPress={() => void goBack()}
          />
        )}
      </SettingsSection>
      {oldThreads.ids.length === 0 ? null : (
        <SettingsSection title={oldThreads.title} footer={oldThreads.note}>
          {oldThreads.ids.map((threadId) => (
            <OldThread key={threadId} environmentId={environmentId} threadId={threadId} />
          ))}
        </SettingsSection>
      )}
    </>
  );
}

function OldThread(props: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) {
  const { environmentId, threadId } = props;
  const selectDetail = useSelectWorkspaceDetail();
  const shell = useAtomValue(
    environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
  );
  return (
    <ListRow
      label={shell?.title ?? threadId}
      onPress={() => selectDetail({ name: "Thread", params: { environmentId, threadId } })}
    />
  );
}
