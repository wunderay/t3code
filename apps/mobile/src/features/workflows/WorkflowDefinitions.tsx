import { NEW_WORKFLOW_FILE } from "@t3tools/client-runtime/workflows";
import { useAtomValue } from "@effect/atom-react";
import {
  StackActions,
  useNavigation,
  usePreventRemove,
  type StaticScreenProps,
} from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionProblem,
} from "@t3tools/contracts/workflow";
import { useGT } from "gt-react-native";
import { useState, useRef } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SkeletonRows } from "../../components/ui/Loading";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportFailure } from "./WorkflowStepCard";

type Params = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly name?: string;
  readonly create?: boolean;
};

function Problems({
  title,
  items,
}: {
  readonly title: string;
  readonly items: readonly WorkflowDefinitionProblem[];
}) {
  if (!items.length) return null;
  return (
    <View accessibilityRole="alert" className="gap-1">
      <Text className="font-t3-medium text-danger-foreground">{title}</Text>
      {items.map(({ file, line, message }) => (
        <Text selectable key={`${file}:${line}:${message}`}>
          {[file, line, message].filter(Boolean).join(": ")}
        </Text>
      ))}
    </View>
  );
}

export function WorkflowDefinitions({ route }: StaticScreenProps<Params>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, label, name, create } = route.params;
  const enabled = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings
    .workflowsEnabled;
  const query = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const canWrite = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );
  const canDelete = useAtomValue(
    serverEnvironment.deleteWorkflowDefinition.permissionAtom(environmentId),
  );
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition);
  const remove = useAtomCommand(serverEnvironment.deleteWorkflowDefinition);
  const deleted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ base: string | undefined; text: string } | null>(
    create ? { base: undefined, text: NEW_WORKFLOW_FILE } : null,
  );
  const [result, setResult] = useState<
    (WorkflowDefinitionChangeResult & { revision: number; text: string }) | null
  >(null);
  const data = query.data;
  const file = data?.files.find((item) => item.name === name);
  // The live list may announce a save before or after its reply.
  const source = result?.changed && result.revision === data?.revision ? result.text : file?.source;
  const dirty = draft !== null;
  const stale = dirty && data !== null && draft.base !== source;
  const blocked = busy || !query.isSuccess || query.isPending;
  usePreventRemove(dirty || busy, ({ data: removal }) => {
    if (deleted.current) {
      navigation.dispatch(removal.action);
      return;
    }
    if (!busy)
      Dialog.confirm({
        title: gt`Discard changes?`,
        message: gt`Your unsaved changes will be lost.`,
        confirmText: gt`Discard changes`,
        cancelText: gt`Keep editing`,
        destructive: true,
        onConfirm: () => navigation.dispatch(removal.action),
      });
  });
  const open = (target: string) => {
    const wanted = target.trim();
    if (!wanted) return;
    const filename = /\.(ts|mts|js|mjs)$/.test(wanted) ? wanted : `${wanted}.ts`;
    navigation.dispatch(
      StackActions.push("WorkflowDefinitions", {
        environmentId,
        label,
        name: filename,
        create: !data?.files.some((item) => item.name === filename),
      }),
    );
  };
  const write = async () => {
    if (!draft || !name || !data || blocked || !canWrite) return;
    setBusy(true);
    const reply = await save({ environmentId, input: { name, source: draft.text } });
    setBusy(false);
    if (reply._tag === "Failure") {
      reportFailure(gt`Could not save`, reply);
      return;
    }
    setResult({ ...reply.value, revision: data.revision, text: draft.text });
    if (reply.value.changed) {
      setDraft(null);
      query.refresh();
    }
  };
  const deleteFile = async () => {
    if (!name || !canDelete || blocked || dirty) return;
    setBusy(true);
    const reply = await remove({ environmentId, input: { name } });
    setBusy(false);
    if (reply._tag === "Failure") {
      reportFailure(gt`Not deleted. Nothing changed on the server.`, reply);
      return;
    }
    if (reply.value.problems.length)
      Dialog.alert(
        reply.value.changed
          ? gt`Deleted, but what runs has not caught up yet.`
          : gt`Not deleted. Nothing changed on the server.`,
        reply.value.problems.map((item) => item.message).join("\n"),
      );
    if (reply.value.changed) {
      query.refresh();
      deleted.current = true;
      navigation.goBack();
    }
  };
  const discard = () => {
    setDraft(null);
    setResult(null);
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={name ?? gt({ context: "workflow definition files" })`Definitions`}
        subtitle={label}
        onBack={() => navigation.goBack()}
        guardBack={dirty || busy}
      />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-3 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {query.error ? (
          <>
            <Text className="text-danger-foreground">{query.error}</Text>
            <Button label={gt`Retry`} onPress={query.refresh} />
          </>
        ) : !data ? (
          <SkeletonRows label={gt`Loading…`} detail className="min-h-18 px-0" />
        ) : null}
        {data && (
          <>
            <Text selectable className="text-sm text-foreground-muted">
              {data.directory}
            </Text>
            <Problems
              title={
                enabled === false
                  ? gt`Workflows are off`
                  : gt`These files do not fit together. What ran before keeps running.`
              }
              items={data.problems}
            />
          </>
        )}
        {name === undefined && data ? (
          <>
            {!data.single && canWrite && (
              <Button
                label={gt`New file`}
                disabled={blocked}
                onPress={() =>
                  Dialog.prompt({
                    title: gt`File name`,
                    initialValue: "",
                    confirmText: gt`Create`,
                    onConfirm: open,
                  })
                }
              />
            )}
            {data.files.length === 0 && (
              <Text>{gt`No workflows yet. Make the first file here, or ask an agent to write one in that folder.`}</Text>
            )}
            {data.files.map((item) => (
              <Pressable
                key={item.name}
                accessibilityRole="button"
                className="border-t border-border-subtle py-3 gap-1 active:opacity-60"
                onPress={() => open(item.name)}
              >
                <Text className="font-mono">{item.name}</Text>
                <Text className="text-sm text-foreground-muted">
                  {item.workflows.join(", ") || gt`Defines no workflows`}
                </Text>
                {item.problems.length > 0 && (
                  <Text className="text-danger-foreground">{gt`Does not load`}</Text>
                )}
              </Pressable>
            ))}
          </>
        ) : name !== undefined && (dirty || source !== undefined) ? (
          <>
            {stale && (
              <>
                <Text className="text-warning-foreground">{gt`The file changed on disk while you were editing. Saving replaces that change.`}</Text>
                <Button
                  label={gt`Load the file and drop my changes`}
                  onPress={discard}
                  disabled={busy}
                />
              </>
            )}
            {result && result.problems.length > 0 ? (
              <Problems
                title={
                  result.changed
                    ? gt`Saved, but it does not run yet.`
                    : gt`Not saved. Nothing changed on the server.`
                }
                items={result.problems}
              />
            ) : (
              <Problems
                title={gt`The file on disk does not load. The last version that did keeps running.`}
                items={file?.problems ?? []}
              />
            )}
            <View className="flex-row items-center gap-2 flex-wrap">
              {canWrite && (
                <Button
                  label={gt`Save`}
                  tone="primary"
                  disabled={blocked || !dirty}
                  onPress={() => {
                    if (stale)
                      Dialog.confirm({
                        title: gt`The file changed on disk while you were editing. Saving replaces that change.`,
                        confirmText: gt`Save`,
                        destructive: true,
                        onConfirm: () => void write(),
                      });
                    else void write();
                  }}
                />
              )}
              {file && !data?.single && canDelete && (
                <Button
                  label={gt`Delete`}
                  disabled={blocked || dirty}
                  onPress={() =>
                    Dialog.confirm({
                      title: gt`Delete ${{ file: name }}? The workflows it defines can no longer be started.`,
                      confirmText: gt`Delete`,
                      destructive: true,
                      onConfirm: () => void deleteFile(),
                    })
                  }
                />
              )}
              <Text className="text-sm text-foreground-muted">
                {busy
                  ? gt`Checking…`
                  : dirty
                    ? gt`Unsaved changes`
                    : !canWrite
                      ? gt`Read-only`
                      : result?.changed && !result.problems.length
                        ? gt`Saved and running`
                        : null}
              </Text>
            </View>
            <TextInput
              accessibilityLabel={name}
              multiline
              autoCorrect={false}
              autoCapitalize="none"
              spellCheck={false}
              textAlignVertical="top"
              className="min-h-80 font-mono text-sm"
              editable={canWrite && !busy}
              value={draft?.text ?? source}
              onChangeText={(text) => {
                const base = draft ? draft.base : source;
                setDraft(text === base && !stale ? null : { text, base });
                if (result && !result.changed) setResult(null);
              }}
            />
          </>
        ) : null}
      </ScreenScrollView>
    </View>
  );
}
