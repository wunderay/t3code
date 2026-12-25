import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useHardwareBack } from "../../lib/backHandler";
import { cn } from "../../lib/cn";
import { useStableCallback } from "../../lib/useStableCallback";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { composerPullRequests } from "../../state/pull-requests";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  canBatchClosePullRequest,
  closePullRequestBatch,
  selectedClosablePullRequests,
  toggledAllClosablePullRequests,
  toggledPullRequestKey,
} from "./pullRequestCloseSelection";
import { scopedPullRequestListKey, type EnvironmentPullRequestListEntry } from "./pullRequestList";
import { pullRequestTarget } from "./usePullRequestDiff";

const NOT_SELECTING = { active: false, keys: new Set<string>() } as const;

/** Touch stand-in for web's shift-drag close sweep: select open rows, then close them together. */
export function usePullRequestCloseSelection(
  entries: readonly EnvironmentPullRequestListEntry[],
  writableEnvironments: ReadonlySet<EnvironmentId>,
  busyKey: string | null,
  onChanged: (
    entry: EnvironmentPullRequestListEntry,
    patch: Partial<EnvironmentPullRequestListEntry>,
  ) => void,
) {
  const gt = useGT();
  const messages = useMessages();
  const run = useAtomCommand(composerPullRequests.runAction, { reportFailure: false });
  const [selection, setSelection] = useState<{
    readonly active: boolean;
    readonly keys: ReadonlySet<string>;
  }>(NOT_SELECTING);
  const [closing, setClosing] = useState(false);
  // State lags a render behind; these refs stop a quick second tap from opening another
  // confirmation or sending the same closes again.
  const confirming = useRef(false);
  const pending = useRef(new Set<string>());
  const scope = { writableEnvironments, busyKey };
  const selected = selection.active
    ? selectedClosablePullRequests(entries, selection.keys, scope)
    : [];
  const selectedKeys = new Set(selected.map(scopedPullRequestListKey));
  const closableCount = entries.filter((entry) => canBatchClosePullRequest(entry, scope)).length;

  const start = (entry?: EnvironmentPullRequestListEntry) => {
    if (closing) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelection({
      active: true,
      keys: new Set(entry === undefined ? [] : [scopedPullRequestListKey(entry)]),
    });
  };
  const cancel = () => {
    if (!closing) setSelection(NOT_SELECTING);
  };
  // Stable, so rows that did not change skip rendering while the selection grows.
  const toggle = useStableCallback((entry: EnvironmentPullRequestListEntry) => {
    if (closing || !canBatchClosePullRequest(entry, scope)) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelection({
      active: true,
      keys: toggledPullRequestKey(selectedKeys, scopedPullRequestListKey(entry)),
    });
  });
  const toggleAll = () => {
    if (closing) return;
    setSelection({
      active: true,
      keys: toggledAllClosablePullRequests(entries, selected.length, scope),
    });
  };
  useHardwareBack(selection.active && !closing, () => {
    cancel();
    return true;
  });

  const close = async (batch: readonly EnvironmentPullRequestListEntry[]) => {
    setClosing(true);
    const { attempted, failures } = await closePullRequestBatch(
      batch,
      pending.current,
      async (entry) => {
        const target = pullRequestTarget({
          environmentId: String(entry.environmentId),
          projectId: String(entry.projectId),
          host: entry.host,
          repository: entry.repository,
          number: entry.number,
        });
        const result = await run({ ...target, input: { ...target.input, action: "close" } });
        if (result._tag === "Failure") {
          const cause = squashAtomCommandFailure(result);
          return cause instanceof Error
            ? (errorDisplayMessage(cause, messages) ?? cause.message)
            : gt`Try again.`;
        }
        // A reply already updated the cached list; without one, mark the row closed here.
        if (result.value === undefined) onChanged(entry, { state: "closed" });
        return null;
      },
    );
    if (failures.length === 0) {
      setSelection(NOT_SELECTING);
      return;
    }
    // The ones that failed stay selected, ready to try again.
    setSelection({
      active: true,
      keys: new Set(failures.map((failure) => scopedPullRequestListKey(failure.entry))),
    });
    const total = attempted.length;
    const closed = total - failures.length;
    Dialog.alert(
      gt`${plural(
        { total },
        {
          one: part`Closed ${{ closed }} of ${{ total }} pull request`,
          other: part`Closed ${{ closed }} of ${{ total }} pull requests`,
        },
      )}`,
      failures
        .slice(0, 3)
        .map((failure) => `#${failure.entry.number}: ${failure.message}`)
        .join("\n"),
    );
  };
  const closeLabel = gt`${plural(
    { count: selected.length },
    {
      one: part`Close ${{ count: selected.length }} pull request`,
      other: part`Close ${{ count: selected.length }} pull requests`,
    },
  )}`;
  const confirmClose = () => {
    if (closing || confirming.current || pending.current.size > 0 || selected.length === 0) return;
    confirming.current = true;
    const release = () => {
      confirming.current = false;
    };
    const batch = selected;
    const title = gt`${plural(
      { count: batch.length },
      {
        one: part`Close ${{ count: batch.length }} pull request?`,
        other: part`Close ${{ count: batch.length }} pull requests?`,
      },
    )}`;
    Dialog.alert(
      title,
      gt`They close without merging their changes.`,
      [
        { text: gt`Cancel`, style: "cancel", onPress: release },
        {
          text: closeLabel,
          style: "destructive",
          onPress: () => {
            release();
            // `finally` here: React Compiler cannot compile a try without a catch.
            void close(batch).finally(() => setClosing(false));
          },
        },
      ],
      // Android reports a dialog closed without an answer, e.g. replaced by another, here.
      { onDismiss: release },
    );
  };

  return {
    active: selection.active,
    selectedKeys,
    closableCount,
    start,
    toggle,
    cancel,
    bar: selection.active ? (
      <PullRequestCloseSelectionBar
        selectedCount={selected.length}
        allSelected={closableCount > 0 && selected.length === closableCount}
        closableCount={closableCount}
        closing={closing}
        closeLabel={closeLabel}
        onCancel={cancel}
        onToggleAll={toggleAll}
        onClose={confirmClose}
      />
    ) : null,
  };
}

function PullRequestCloseSelectionBar(props: {
  readonly selectedCount: number;
  readonly allSelected: boolean;
  readonly closableCount: number;
  readonly closing: boolean;
  readonly closeLabel: string;
  readonly onCancel: () => void;
  readonly onToggleAll: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const borderRadius = Platform.OS === "ios" ? 24 : MOBILE_SHAPE.toast;
  const closeDisabled = props.closing || props.selectedCount === 0;
  const toggleAllDisabled = props.closing || props.closableCount === 0;
  const countLabel =
    props.selectedCount === 0
      ? gt`Select pull requests to close`
      : gt`${plural(
          { count: props.selectedCount },
          {
            one: part`${{ count: props.selectedCount }} selected`,
            other: part`${{ count: props.selectedCount }} selected`,
          },
        )}`;
  return (
    <GlassSurface
      chrome={Platform.OS === "ios" && colorScheme === "dark" ? "none" : undefined}
      tintColor={Platform.OS === "ios" ? null : undefined}
      className={Platform.OS === "ios" ? "bg-transparent" : undefined}
      style={{ borderRadius }}
    >
      <View className="gap-2 px-3 pb-3 pt-2">
        <View className="flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Cancel selection`}
            accessibilityState={{ disabled: props.closing }}
            disabled={props.closing}
            hitSlop={4}
            onPress={props.onCancel}
            className="h-10 w-10 items-center justify-center rounded-full active:bg-subtle"
            style={{ opacity: props.closing ? 0.45 : 1 }}
          >
            <SymbolView name="xmark" size={16} tintColorClassName="accent-icon" weight="semibold" />
          </Pressable>
          <View className="min-w-0 flex-1" accessibilityLiveRegion="polite">
            <AppText textRole="footnote" numberOfLines={1} className="font-t3-semibold">
              {countLabel}
            </AppText>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.allSelected ? gt`Deselect all` : gt`Select all`}
            accessibilityState={{ disabled: toggleAllDisabled }}
            disabled={toggleAllDisabled}
            hitSlop={4}
            onPress={props.onToggleAll}
            className="min-h-10 items-center justify-center rounded-full px-2.5 active:bg-subtle"
            style={{ opacity: toggleAllDisabled ? 0.45 : 1 }}
          >
            <AppText textRole="footnote" className="font-t3-medium text-primary-text">
              {props.allSelected ? gt`Deselect all` : gt`Select all`}
            </AppText>
          </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.closeLabel}
          accessibilityState={{ disabled: closeDisabled, busy: props.closing }}
          disabled={closeDisabled}
          onPress={props.onClose}
          className={cn(
            "min-h-[44px] flex-row items-center justify-center gap-1.5 rounded-full px-3.5 active:opacity-75",
            closeDisabled ? "bg-subtle-strong" : "bg-primary",
          )}
        >
          {props.closing ? (
            <AppActivityIndicator colorClassName="accent-foreground-muted" />
          ) : (
            <SymbolView
              name="xmark"
              size={15}
              tintColorClassName={
                closeDisabled ? "accent-foreground-muted" : "accent-primary-foreground"
              }
              weight="semibold"
            />
          )}
          <AppText
            textRole="footnote"
            numberOfLines={1}
            className={cn(
              "min-w-0 shrink font-t3-medium",
              closeDisabled ? "text-foreground-muted" : "text-primary-foreground",
            )}
          >
            {props.closeLabel}
          </AppText>
        </Pressable>
      </View>
    </GlassSurface>
  );
}
