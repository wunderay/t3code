import { type EnvironmentId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { searchableMessageSegments } from "@t3tools/shared/threadFindText";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { type TextInputInstance, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { SearchField } from "../../components/ui/SearchField";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import type { SelectableMarkdownSkill } from "../../native/SelectableMarkdownText.types";
import {
  closeThreadFind,
  matchExcerpt,
  INITIAL_THREAD_FIND_CURSOR,
  stepThreadFindCursor,
} from "./threadFind";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";

const MAX_QUERY_LENGTH = 200;

function findMessage(
  items: ReturnType<typeof useTimelineVisibleTurnItems>,
  messageId: string,
): Parameters<typeof searchableMessageSegments>[0] | null {
  for (const { item } of items) {
    if (item.type === "user_message" && item.messageId === messageId) {
      return { role: "user", text: item.text, streaming: false, context: item.context };
    }
    if (item.type === "assistant_message" && item.messageId === messageId) {
      return {
        role: "assistant",
        text: item.text,
        streaming: item.streaming,
        context: undefined,
      };
    }
  }
  return null;
}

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
  const streaming = useEnvironmentServerConfig(props.environmentId)?.threadFindProgressive === true;
  const skills = props.skills.map(({ name, displayName }) =>
    displayName ? { name, displayName } : { name },
  );
  const findInThread = streaming
    ? orchestrationEnvironment.threadFindProgressive
    : orchestrationEnvironment.threadFind;
  const result = useEnvironmentQuery(
    debounced.length > 0 && debounced === normalized
      ? findInThread({
          environmentId: props.environmentId,
          input: {
            threadId: props.threadId,
            query: debounced,
            skills,
            ...(cursor.start ? { start: cursor.start } : {}),
            ...(cursor.offset !== 0 ? { offset: cursor.offset } : {}),
          },
        })
      : null,
  );
  // A step loads a new request; the last answer stays on screen until it arrives.
  const [shown, setShown] = useState(result.data);
  if (result.data !== null && result.data !== shown) setShown(result.data);
  const answered =
    normalized.length > 0 &&
    debounced === normalized &&
    !result.isPending &&
    result.data?.complete !== false;
  const match = normalized.length > 0 && !result.error ? (shown?.match ?? null) : null;
  const total = normalized.length > 0 && !result.error ? (shown?.totalMatches ?? 0) : 0;
  const activeIndex = shown?.activeIndex ?? 0;

  const entryId = match?.entryId ?? null;
  const items = useTimelineVisibleTurnItems(props);
  const message = match ? findMessage(items, match.entryId) : null;
  const excerpt =
    match && message
      ? matchExcerpt(
          searchableMessageSegments(message, undefined, skills) ?? [],
          normalized,
          match.occurrence,
        )
      : null;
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
        : shown === null || (total === 0 && shown.complete === false)
          ? gt`Searching…`
          : total === 0
            ? gt`No matches`
            : gt`${{ index: activeIndex + 1 }} of ${{ total: shown.complete === false ? total + "+" : total }}`;

  return (
    <View className="mb-2 rounded-[24px] border border-border-subtle bg-card">
      {excerpt ? (
        <Text numberOfLines={2} className="px-4 pt-2 text-sm text-foreground-muted">
          {excerpt[0]}
          <Text className="bg-primary/20 text-foreground font-t3-bold">{excerpt[1]}</Text>
          {excerpt[2]}
        </Text>
      ) : null}
      <View className="w-full flex-row items-center gap-1 px-1.5 py-1.5">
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
    </View>
  );
}
