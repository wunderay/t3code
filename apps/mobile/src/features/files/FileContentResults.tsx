import { LegendList } from "@legendapp/list/react-native";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROJECT_SEARCH_CONTENTS_QUERY_MAX_LENGTH } from "@t3tools/contracts/project";
import { useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useContentBottomInset, useContentTopInset } from "../../components/ui/useBarInset";
import { LoadingLine } from "../../components/ui/Loading";
import { projectContentSearch } from "../../state/projects";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";

export function FileContentResults(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly query: string;
  readonly header: ReactNode;
  readonly onSelect: (path: string, line?: number) => void;
}) {
  const gt = useGT();
  const query = useDebouncedValue(props.query, 200);
  const [caseSensitive, setCase] = useState(false);
  const [wholeWord, setWord] = useState(false);
  const [useRegex, setRegex] = useState(false);
  const tooLong = props.query.length > PROJECT_SEARCH_CONTENTS_QUERY_MAX_LENGTH;
  const result = useEnvironmentQuery(
    !tooLong && query && query === props.query
      ? projectContentSearch({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, query, caseSensitive, wholeWord, useRegex, limit: 200 },
        })
      : null,
  );
  const top = useContentTopInset(),
    bottom = useContentBottomInset();
  return (
    <LegendList
      renderScrollComponent={NativeScrollView}
      contentInset={{ top, bottom }}
      contentInsetAdjustmentBehavior="never"
      className="flex-1"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      data={result.data?.matches ?? []}
      estimatedItemSize={70}
      keyExtractor={(item) => JSON.stringify([item.path, item.lineNumber])}
      ListHeaderComponent={
        <>
          {props.header}
          <View className="mx-4 mb-2 flex-row flex-wrap gap-2">
            <Button
              label={gt`Match case`}
              size="compact"
              tone={caseSensitive ? "primary" : "secondary"}
              onPress={() => setCase(!caseSensitive)}
            />
            <Button
              label={gt`Whole word`}
              size="compact"
              tone={wholeWord ? "primary" : "secondary"}
              onPress={() => setWord(!wholeWord)}
            />
            <Button
              label={gt`Regex`}
              size="compact"
              tone={useRegex ? "primary" : "secondary"}
              onPress={() => setRegex(!useRegex)}
            />
          </View>
          {result.data?.regexFallbackError ? (
            <Text className="mx-4 text-danger-foreground">{result.data.regexFallbackError}</Text>
          ) : null}
          {result.data?.truncated ? (
            <Text className="mx-4 text-foreground-muted">{gt`More search results available. Refine your search to see them.`}</Text>
          ) : null}
        </>
      }
      ListEmptyComponent={
        <View className="p-4 gap-2">
          {!tooLong && !result.error && !result.data ? (
            <LoadingLine label={gt`Searching…`} />
          ) : (
            <Text className="text-foreground-muted">
              {tooLong ? gt`Search query is too long.` : (result.error ?? gt`No matches`)}
            </Text>
          )}
          {result.error ? <Button label={gt`Try again`} onPress={result.refresh} /> : null}
        </View>
      }
      renderItem={({ item }) => {
        const range = item.matchRanges[0];
        return (
          <Pressable
            accessibilityRole="button"
            className="px-4 py-3 gap-1 active:bg-card"
            onPress={() => props.onSelect(item.path, item.lineNumber)}
          >
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              className="text-sm text-foreground font-t3-bold"
            >
              {item.path}:{item.lineNumber}
            </Text>
            <Text numberOfLines={2} className="text-xs text-foreground-muted">
              {range ? (
                <>
                  {item.lineContent.slice(Math.max(0, range.start - 32), range.start)}
                  <Text className="bg-primary/20 text-foreground">
                    {item.lineContent.slice(range.start, range.end)}
                  </Text>
                  {item.lineContent.slice(range.end, range.end + 90)}
                </>
              ) : (
                item.lineContent
              )}
            </Text>
          </Pressable>
        );
      }}
    />
  );
}
