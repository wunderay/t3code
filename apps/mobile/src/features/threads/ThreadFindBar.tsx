import { type EnvironmentId, MessageId, type ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { type TextInputInstance, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { SearchField } from "../../components/ui/SearchField";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import type { SelectableMarkdownSkill } from "../../native/SelectableMarkdownText.types";
import { closeThreadFind, INITIAL_THREAD_FIND_CURSOR, stepThreadFindCursor } from "./threadFind";
import { requestThreadMessageJump } from "./threadMessageJump";

const MAX_QUERY_LENGTH = 200;

/** Finds text in the open thread on its server and scrolls the feed to each match. */
export function ThreadFindBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
  /** Skill chips match by display name, as on web. */
  readonly skills: ReadonlyArray<SelectableMarkdownSkill>;
}) {
  const gt = useGT();
  const inputRef = useRef<TextInputInstance | null>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(INITIAL_THREAD_FIND_CURSOR);
  const normalized = query.trim().slice(0, MAX_QUERY_LENGTH);
  const debounced = useDebouncedValue(normalized, 100);
  const result = useEnvironmentQuery(
    debounced.length > 0 && debounced === normalized
      ? orchestrationEnvironment.threadFind({
          environmentId: props.environmentId,
          input: {
            threadId: props.threadId,
            query: debounced,
            skills: props.skills.map(({ name, displayName }) =>
              displayName ? { name, displayName } : { name },
            ),
            ...(cursor.start ? { start: cursor.start } : {}),
            ...(cursor.offset !== 0 ? { offset: cursor.offset } : {}),
          },
        })
      : null,
  );
  // A step loads a new request; the last answer stays on screen until it arrives.
  const [shown, setShown] = useState(result.data);
  if (result.data !== null && result.data !== shown) setShown(result.data);
  const answered = normalized.length > 0 && debounced === normalized && !result.isPending;
  const match = normalized.length > 0 ? (shown?.match ?? null) : null;
  const total = normalized.length > 0 ? (shown?.totalMatches ?? 0) : 0;
  const activeIndex = shown?.activeIndex ?? 0;

  const entryId = match?.entryId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the feed, an external store, to scroll to the match the server picked
  useEffect(() => {
    if (entryId !== null) requestThreadMessageJump(props.threadKey, MessageId.make(entryId));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each step lands again, also on another match in the same message
  }, [entryId, activeIndex, props.threadKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- find is a module store; leaving the thread closes it so it does not reopen empty
  useEffect(() => () => closeThreadFind(props.threadKey), [props.threadKey]);

  const changeQuery = (next: string) => {
    setQuery(next);
    setCursor(INITIAL_THREAD_FIND_CURSOR);
    setShown(null);
  };
  const step = (delta: number) => {
    if (total === 0) return;
    setCursor((current) => stepThreadFindCursor(current, match, answered, delta));
  };
  const status =
    normalized.length === 0
      ? null
      : result.error !== null
        ? gt`Search failed`
        : shown === null
          ? gt`Searching…`
          : total === 0
            ? gt`No matches`
            : gt`${{ index: activeIndex + 1 }} of ${{ total }}`;

  return (
    <View className="mb-2 w-full flex-row items-center gap-1 rounded-[24px] border border-border-subtle bg-card px-1.5 py-1.5">
      <SearchField
        inputRef={inputRef}
        accessibilityLabel={gt`Find in thread`}
        clearAccessibilityLabel={gt`Clear search`}
        placeholder={gt`Find in thread`}
        value={query}
        onChangeText={changeQuery}
      />
      {status !== null ? (
        <Text
          accessibilityLiveRegion="polite"
          className="px-1 text-xs tabular-nums text-foreground-muted"
          numberOfLines={1}
        >
          {status}
        </Text>
      ) : null}
      <IconButton
        icon="chevron.up"
        accessibilityLabel={gt`Previous match`}
        disabled={total === 0}
        onPress={() => step(-1)}
      />
      <IconButton
        icon="chevron.down"
        accessibilityLabel={gt`Next match`}
        disabled={total === 0}
        onPress={() => step(1)}
      />
      <IconButton
        icon="xmark"
        accessibilityLabel={gt`Close find`}
        onPress={() => closeThreadFind()}
      />
    </View>
  );
}
