import {
  SIDEBAR_ROW_ITEMS,
  findSidebarRowToken,
  moveSidebarRowToken,
  type SidebarRowLayout,
  type SidebarRowLine,
  type SidebarRowToken,
} from "@t3tools/client-runtime/thread-row-layout";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { LaneChip, LaneDragOverlay, useLaneDrag } from "../../components/ui/LaneDrag";
import { cn } from "../../lib/cn";
import { threadRowItemNode, type ThreadRowItemContent } from "../threads/thread-list-items";

const LINES = ["top", "middle", "bottom", "hidden"] as const;

/**
 * The thread row lines as lanes of chips. Touch and hold a chip to drag it to another line or
 * position; screen readers get the same moves as actions on each chip.
 */
export function ThreadRowLayoutLanes(props: {
  readonly layout: SidebarRowLayout;
  readonly disabled: boolean;
  readonly edit: (change: (current: SidebarRowLayout) => SidebarRowLayout) => void;
  /** The sample thread each chip shows its item from. */
  readonly sample: ThreadRowItemContent;
  readonly onDragActiveChange: (active: boolean) => void;
  /** Opens the Icon only or Icon and name choice for an item that has one. */
  readonly onChooseForm: (token: SidebarRowToken) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { layout, edit } = props;
  const lineLabels: Record<SidebarRowLine, string> = {
    top: gt({ context: "thread row line" })`Top`,
    middle: gt({ context: "thread row line" })`Middle`,
    bottom: gt({ context: "thread row line" })`Bottom`,
    hidden: gt({ context: "thread row item that is not shown" })`Hidden`,
  };
  const itemLabel = (token: SidebarRowToken) =>
    m(SIDEBAR_ROW_ITEMS.find((item) => item.id === token.id)?.label ?? SIDEBAR_ROW_ITEMS[0].label);
  // The thread list does not track terminals.
  const shown = (line: SidebarRowLine) => layout[line].filter((token) => token.id !== "terminals");

  const { draggedKey, targetLane, overlay, setContainer, setLane, chip } = useLaneDrag({
    lanes: LINES.map((line) => ({ id: line, keys: shown(line).map((token) => token.key) })),
    disabled: props.disabled,
    accepts: (key, line) =>
      line !== "hidden" || findSidebarRowToken(layout, key)?.token.id !== "title",
    onDrop: (key, line, beforeKey) =>
      edit((current) => {
        const others = current[line].filter((token) => token.key !== key);
        const index =
          beforeKey === null ? others.length : others.findIndex((token) => token.key === beforeKey);
        return moveSidebarRowToken(current, key, line, index === -1 ? others.length : index);
      }),
    onActiveChange: props.onDragActiveChange,
  });
  const dragged = draggedKey ? findSidebarRowToken(layout, draggedKey)?.token : undefined;

  return (
    <View ref={setContainer}>
      {LINES.map((line, lineIndex) => {
        const tokens = shown(line);
        const refusesDrag = line === "hidden" && dragged?.id === "title";
        return (
          <View
            key={line}
            ref={(view) => setLane(line, view)}
            className={cn(
              "flex-row gap-2.5 py-3 pl-4 pr-3.5",
              lineIndex > 0 && "border-t border-border-subtle",
              targetLane === line && "bg-primary/10",
              refusesDrag && "opacity-50",
            )}
          >
            <Text className="w-[58px] pt-1.5 text-sm text-foreground-muted">
              {lineLabels[line]}
            </Text>
            <View className="min-w-0 flex-1 flex-row flex-wrap gap-1.5">
              {tokens.length === 0 ? (
                <Text className="py-1.5 text-sm text-foreground-tertiary">
                  {line === "hidden"
                    ? gt`Drag an item here to hide it.`
                    : gt({ context: "empty thread row line" })`Drag an item here.`}
                </Text>
              ) : null}
              {tokens.map((token, shownIndex) => {
                const found = findSidebarRowToken(layout, token.key);
                const index = found?.index ?? 0;
                const label = itemLabel(token);
                const lineMoves = (["top", "middle", "bottom"] as const).filter(
                  (other) => other !== line,
                );
                const canHide = line !== "hidden" && token.id !== "title";
                return (
                  <LaneChip
                    key={token.key}
                    {...chip(token.key)}
                    accessibilityLabel={label}
                    accessibilityValue={lineLabels[line]}
                    accessibilityActions={[
                      ...(line !== "hidden" && shownIndex > 0
                        ? [{ name: "earlier", label: gt`Move ${{ item: label }} earlier` }]
                        : []),
                      ...(line !== "hidden" && shownIndex < tokens.length - 1
                        ? [{ name: "later", label: gt`Move ${{ item: label }} later` }]
                        : []),
                      ...lineMoves.map((other) => ({
                        name: other,
                        label: gt`Move ${{ item: label }} to ${{ line: lineLabels[other] }}`,
                      })),
                      ...(token.form
                        ? [{ name: "form", label: gt`Show ${{ item: label }} as` }]
                        : []),
                      ...(canHide
                        ? [
                            {
                              name: "hidden",
                              label:
                                token.id === "spacer"
                                  ? gt`Remove ${{ item: label }}`
                                  : gt`Hide ${{ item: label }}`,
                            },
                          ]
                        : []),
                    ]}
                    onAccessibilityAction={(action) => {
                      if (props.disabled || !found) return;
                      if (action === "form") {
                        props.onChooseForm(token);
                        return;
                      }
                      if (action === "earlier" || action === "later") {
                        edit((current) =>
                          moveSidebarRowToken(
                            current,
                            token.key,
                            line,
                            index + (action === "earlier" ? -1 : 1),
                          ),
                        );
                        return;
                      }
                      if (LINES.some((other) => other === action)) {
                        edit((current) =>
                          moveSidebarRowToken(
                            current,
                            token.key,
                            action as SidebarRowLine,
                            Number.POSITIVE_INFINITY,
                          ),
                        );
                      }
                    }}
                    onPress={
                      token.form && !props.disabled ? () => props.onChooseForm(token) : undefined
                    }
                  >
                    <LayoutChip token={token} content={props.sample} />
                  </LaneChip>
                );
              })}
            </View>
          </View>
        );
      })}
      {dragged ? (
        <LaneDragOverlay overlay={overlay}>
          <View className="rounded-full bg-grouped-card shadow-md">
            <LayoutChip token={dragged} content={props.sample} />
          </View>
          <View className="rounded-full bg-foreground px-2.5 py-1 shadow-md">
            <Text className="text-xs font-t3-bold text-screen">{itemLabel(dragged)}</Text>
          </View>
        </LaneDragOverlay>
      ) : null}
    </View>
  );
}

/** A small copy of what the item shows in the sample row. */
function LayoutChip(props: {
  readonly token: SidebarRowToken;
  readonly content: ThreadRowItemContent;
}) {
  const m = useMessages();
  const gt = useGT();
  const { token, content } = props;
  if (token.id === "spacer") {
    return (
      <View className="h-[30px] flex-row items-center gap-1 rounded-full border border-dashed border-border px-3">
        <SymbolView
          name="arrow.left.arrow.right"
          size={14}
          tintColorClassName="accent-foreground-tertiary"
        />
        <Text className="text-sm text-foreground-muted">
          {gt({ context: "flexible empty space in a layout" })`Spacer`}
        </Text>
      </View>
    );
  }
  return (
    <View className="h-[30px] min-w-10 items-center justify-center rounded-full bg-subtle px-3">
      <View
        className="flex-row items-center gap-1.5"
        style={{ maxWidth: token.id === "title" ? 170 : 150 }}
      >
        {token.id === "title" ? (
          <Text className="shrink font-t3-medium text-foreground" numberOfLines={1}>
            {content.title}
          </Text>
        ) : (
          threadRowItemNode(token, content, m)
        )}
        {token.form ? (
          <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground-muted" />
        ) : null}
      </View>
    </View>
  );
}
