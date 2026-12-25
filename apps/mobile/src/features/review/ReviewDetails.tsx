import { LegendList } from "@legendapp/list/react-native";
import { usePreventRemove } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts/review";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ContentStatus } from "../../components/ui/ContentBand";
import { PaneListItem } from "../../components/ui/PaneListItem";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { useAtomCommand } from "../../state/use-atom-command";
import { wholeFileLines, type ReviewRenderableFile } from "./reviewModel";

export function ReviewDetails({
  environmentId,
  cwd,
  baseRef,
  source,
  files,
  onClose,
  onCommit,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** The chosen base of Changes, whose commits the list shows. */
  readonly baseRef: string | null;
  readonly source: ReviewDiffPreviewSource | null;
  readonly files: readonly ReviewRenderableFile[];
  readonly onClose: () => void;
  readonly onCommit: (sha: string) => void;
}) {
  const gt = useGT();
  const commits = useEnvironmentQuery(
    source === null
      ? reviewEnvironment.branchCommits({
          environmentId,
          input: { cwd, ...(baseRef === null ? {} : { baseRef }) },
        })
      : null,
  );
  const read = useAtomCommand(reviewEnvironment.diffFileContents, { reportFailure: false });
  const [expanded, setExpanded] = useState<{
    path: string;
    lines?: Exclude<ReturnType<typeof wholeFileLines>, string>;
    error?: string;
  } | null>(null);
  const back = () => (expanded ? setExpanded(null) : onClose());
  usePreventRemove(true, back);
  const open = async (file: ReviewRenderableFile) => {
    if (!source) return;
    const target = { path: file.path };
    setExpanded(target);
    const reply = await read({
      environmentId,
      input: {
        cwd,
        sourceKind: source.kind,
        baseRef: source.baseRef,
        headRef: source.headRef,
        oldPath: file.previousPath ?? file.path,
        newPath: file.path,
        changeType: file.changeType,
      },
    });
    const lines = reply._tag === "Success" ? wholeFileLines(reply.value, file.rows) : null;
    const result =
      reply._tag === "Failure"
        ? { error: String(squashAtomCommandFailure(reply)) }
        : lines === "large"
          ? { error: gt`This diff is too large to show in full.` }
          : lines === "stale" || !lines
            ? {
                error: gt`This file changed since the diff was loaded. Refresh the diff to expand it.`,
              }
            : { lines };
    setExpanded((current) => (current === target ? { ...target, ...result } : current));
  };
  const title = source ? gt`Show full file` : gt`Commits`;
  return (
    <>
      <AppBar title={expanded?.path ?? title} onBack={back} guardBack hideBottomBorder />
      <ScreenContent>
        {expanded ? (
          expanded.lines ? (
            <LegendList
              renderScrollComponent={NativeScrollView}
              data={expanded.lines}
              estimatedItemSize={22}
              recycleItems
              contentInsetAdjustmentBehavior="automatic"
              ListEmptyComponent={<ContentStatus detail={gt`(empty)`} />}
              renderItem={({ item }) => (
                <View
                  className={
                    item.old === null
                      ? "flex-row bg-emerald-500/15"
                      : item.next === null
                        ? "flex-row bg-rose-500/15"
                        : "flex-row"
                  }
                >
                  <Text className="w-13 text-right font-mono text-xs text-foreground-muted">
                    {item.old}
                  </Text>
                  <Text className="w-13 text-right font-mono text-xs text-foreground-muted">
                    {item.next}
                  </Text>
                  <Text className="px-2 font-mono text-xs">
                    {item.old === null ? "+" : item.next === null ? "−" : " "}
                  </Text>
                  <Text selectable className="flex-1 font-mono text-xs">
                    {item.text}
                  </Text>
                </View>
              )}
            />
          ) : (
            <ContentStatus loading={!expanded.error} detail={expanded.error ?? gt`Loading…`} />
          )
        ) : source ? (
          <LegendList
            renderScrollComponent={NativeScrollView}
            data={files}
            keyExtractor={(item) => item.id}
            estimatedItemSize={52}
            contentInsetAdjustmentBehavior="automatic"
            renderItem={({ item }) => (
              <PaneListItem selected={false} onPress={() => void open(item)}>
                <Text className="text-sm">{item.path}</Text>
              </PaneListItem>
            )}
          />
        ) : !commits.data ? (
          <ContentStatus loading={!commits.error} detail={commits.error ?? gt`Loading…`} />
        ) : (
          <LegendList
            renderScrollComponent={NativeScrollView}
            data={commits.data.commits}
            keyExtractor={(item) => item.sha}
            estimatedItemSize={64}
            contentInsetAdjustmentBehavior="automatic"
            ListEmptyComponent={<ContentStatus detail={gt`No commits on this branch.`} />}
            ListFooterComponent={
              commits.data.truncated ? (
                <Text className="p-3 text-sm text-foreground-muted">
                  <T>Older commits are not shown.</T>
                </Text>
              ) : null
            }
            renderItem={({ item }) => (
              <PaneListItem selected={false} onPress={() => onCommit(item.sha)}>
                <Text className="font-t3-medium text-sm">{item.subject}</Text>
                <Text className="text-xs text-foreground-muted">
                  {item.sha.slice(0, 7)} · {new Date(item.committedAt).toLocaleString()}
                </Text>
              </PaneListItem>
            )}
          />
        )}
      </ScreenContent>
    </>
  );
}
