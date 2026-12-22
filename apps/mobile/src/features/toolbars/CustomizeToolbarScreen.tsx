import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { LaneChip, LaneDragOverlay, useLaneDrag } from "../../components/ui/LaneDrag";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import type { ToolbarName } from "../../persistence/mobile-preferences";
import { environmentServerConfigsAtom } from "../../state/server";
import { useWorkspacePaneState } from "../layout/adaptive-workspace-context";
import { NAVIGATION_TAB_ICONS, WORKSPACE_TAB_LABELS } from "../layout/workspace/navigation-tabs";
import type { HomeToolbarItem } from "./home-toolbar";
import { THREAD_TOOLBAR_CATALOG } from "./thread-toolbar";
import {
  placeToolbarItem,
  removeToolbarItem,
  resolveToolbar,
  splitThreadToolbar,
  toolbarMoves,
  toolbarPalette,
  type ThreadToolbarItem,
  type ToolbarDefinition,
} from "./toolbar-model";
import { useHomeToolbar, useHomeToolbarTab, useNewThreadOnHomeBar } from "./use-home-toolbar";
import { TOOLBARS, useEditToolbar, useSavedToolbar, type ToolbarItem } from "./use-toolbar";

interface BarProps<Item extends string> {
  readonly title: string;
  readonly definition: ToolbarDefinition<Item>;
  readonly name: ToolbarName;
  /** What a button looks like, or null for one this device has no use for. */
  readonly look: (item: Item) => { readonly label: string; readonly icon: AppSymbolName } | null;
  /** The buttons that fit on the bar; the rest of the bar's buttons go to its menu. */
  readonly visible: ReadonlyArray<Item>;
}

export function CustomizeToolbarScreen({
  route,
}: StaticScreenProps<{ readonly bar: ToolbarName }>) {
  return route.params.bar === "home" ? <CustomizeHomeToolbar /> : <CustomizeThreadToolbar />;
}

function CustomizeHomeToolbar() {
  const gt = useGT();
  const m = useMessages();
  const { visible, showsNewThread } = useHomeToolbar();
  const tabOf = useHomeToolbarTab();
  const newThreadOnBar = useNewThreadOnHomeBar();
  const look = (item: HomeToolbarItem) => {
    if (item === "newThread") {
      return newThreadOnBar
        ? {
            label: Platform.OS === "ios" ? gt`New chat` : gt`New thread`,
            icon: "square.and.pencil" as const,
          }
        : null;
    }
    const tab = tabOf(item);
    if (tab === undefined) return null;
    return tab === "settings"
      ? { label: gt`Settings`, icon: "gearshape" as const }
      : { label: m(WORKSPACE_TAB_LABELS[tab]), icon: NAVIGATION_TAB_ICONS[tab] };
  };
  return (
    <CustomizeToolbar
      name="home"
      title={gt`Home toolbar`}
      definition={TOOLBARS.home}
      look={look}
      visible={newThreadOnBar && showsNewThread ? [...visible, "newThread"] : visible}
    />
  );
}

function CustomizeThreadToolbar() {
  const gt = useGT();
  const m = useMessages();
  const { threadPanes } = useWorkspacePaneState();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const hasDevin = [...serverConfigs.values()].some((config) =>
    config.availableEditors.includes("devin"),
  );
  const isAvailable = (item: ThreadToolbarItem) => item !== "devin" || hasDevin;
  const { visible } = splitThreadToolbar({
    platform: Platform.OS,
    saved: useSavedToolbar("thread"),
    isAvailable,
    panes: threadPanes,
  });
  return (
    <CustomizeToolbar
      name="thread"
      title={gt`Thread toolbar`}
      definition={TOOLBARS.thread}
      look={(item: ThreadToolbarItem) =>
        isAvailable(item)
          ? {
              label: m(THREAD_TOOLBAR_CATALOG[item].label),
              icon: THREAD_TOOLBAR_CATALOG[item].icon,
            }
          : null
      }
      visible={visible}
    />
  );
}

function CustomizeToolbar<Item extends ToolbarItem>(props: BarProps<Item>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { definition, look, name } = props;
  const saved = useSavedToolbar(name);
  const edit = useEditToolbar(name, definition);
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState<Item | null>(null);
  const layout = resolveToolbar(definition, saved);
  const shown = layout.filter((item) => look(item) !== null);
  const palette = toolbarPalette(definition, layout).filter((item) => look(item) !== null);
  const crowdedOut = shown.filter((item) => !props.visible.includes(item));
  const itemOf = (key: string | null) => definition.items.find((item) => item === key);

  const { draggedKey, targetLane, overlay, setContainer, setLane, chip } = useLaneDrag({
    lanes: [
      { id: "bar", keys: shown },
      { id: "palette", keys: palette },
    ],
    disabled: false,
    accepts: (key, lane) =>
      lane === "bar" || !definition.required.some((required) => required === key),
    onDrop: (key, lane, beforeKey) => {
      const item = itemOf(key);
      if (!item) return;
      edit((current) =>
        lane === "bar"
          ? placeToolbarItem(definition, current, item, itemOf(beforeKey) ?? null)
          : removeToolbarItem(definition, current, item),
      );
    },
    onActiveChange: setDragging,
  });

  const movesOf = (item: Item) => {
    const label = look(item)?.label ?? "";
    const faces = {
      add: { icon: "plus", label: gt`Add ${{ item: label }}` },
      left: { icon: "arrow.left", label: gt`Move ${{ item: label }} left` },
      right: { icon: "arrow.right", label: gt`Move ${{ item: label }} right` },
      remove: { icon: "minus", label: gt`Remove ${{ item: label }}` },
    } as const;
    return toolbarMoves(definition, shown, item).map(({ move, apply }) => ({
      ...faces[move],
      name: move,
      run: () => edit(apply),
    }));
  };

  // What else a thread shows varies, so only the home bar is sure of its room.
  const crowdedNote =
    name === "home"
      ? gt`No room on the bar, so in its menu`
      : gt`May not fit on the bar, then in a menu`;
  const barChip = (item: Item) => {
    const face = look(item);
    if (!face) return null;
    const moves = movesOf(item);
    return (
      <LaneChip
        key={item}
        {...chip(item)}
        accessibilityLabel={face.label}
        accessibilityValue={crowdedOut.includes(item) ? crowdedNote : gt`On the bar`}
        accessibilityActions={moves}
        onAccessibilityAction={(action) => moves.find((move) => move.name === action)?.run()}
        onPress={() => setSelected((current) => (current === item ? null : item))}
      >
        <BarIcon icon={face.icon} selected={selected === item} />
      </LaneChip>
    );
  };
  const paletteChip = (item: Item) => {
    const face = look(item);
    if (!face) return null;
    const add = movesOf(item);
    return (
      <LaneChip
        key={item}
        {...chip(item)}
        accessibilityLabel={face.label}
        accessibilityValue={gt`Not on the bar`}
        accessibilityActions={add}
        onAccessibilityAction={() => add[0]?.run()}
        onPress={() => add[0]?.run()}
      >
        <PaletteFace {...face} />
      </LaneChip>
    );
  };
  const selectedFace = selected && shown.includes(selected) ? look(selected) : null;
  const draggedItem = itemOf(draggedKey);
  const draggedFace = draggedItem ? look(draggedItem) : null;
  const close = () => navigation.goBack();
  const onBar = shown.filter((item) => props.visible.includes(item));

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={props.title}
        onClose={close}
        confirm={{ label: gt({ context: "button that closes an editor" })`Done`, onPress: close }}
      />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        scrollEnabled={!dragging}
      >
        <View ref={setContainer} className="gap-6">
          <ListSection
            title={gt({ context: "sample of how the bar looks" })`Preview`}
            footer={gt`Touch and hold a button to drag it, or tap it to move or remove it. Changes apply at once.`}
          >
            <View
              ref={(view) => setLane("bar", view)}
              className={cn("gap-2 px-2 py-3", targetLane === "bar" && "bg-primary/10")}
            >
              {name === "home" ? (
                <View className="flex-row items-center gap-3">
                  <View className="min-w-0 flex-1 flex-row items-center justify-around rounded-full bg-subtle">
                    {onBar.filter((item) => item !== definition.last).map(barChip)}
                    {palette.length + crowdedOut.length > 0 ? (
                      <BarIcon icon="ellipsis" fixed />
                    ) : null}
                  </View>
                  {onBar.filter((item) => item === definition.last).map(barChip)}
                </View>
              ) : (
                <View className="flex-row items-center">
                  <BarIcon icon={Platform.OS === "ios" ? "chevron.left" : "arrow.left"} fixed />
                  <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-foreground">
                    {gt({ context: "sample thread title" })`Thread title`}
                  </Text>
                  {onBar.map(barChip)}
                  <BarIcon icon="ellipsis.circle" fixed />
                </View>
              )}
              {crowdedOut.length > 0 ? (
                <View className="gap-1 border-t border-border-subtle pt-2">
                  <Text textRole="footnote" className="px-2 text-foreground-muted">
                    {crowdedNote}
                  </Text>
                  <View className="flex-row flex-wrap">{crowdedOut.map(barChip)}</View>
                </View>
              ) : null}
            </View>
            {selected && selectedFace ? (
              <View className="flex-row items-center gap-1 border-t border-border-subtle py-1 pl-4 pr-2">
                <Text numberOfLines={1} className="min-w-0 flex-1 text-foreground">
                  {selectedFace.label}
                </Text>
                {movesOf(selected).map((move) => (
                  <IconButton
                    key={move.name}
                    icon={move.icon}
                    accessibilityLabel={move.label}
                    onPress={move.run}
                  />
                ))}
              </View>
            ) : null}
          </ListSection>
          <ListSection
            title={gt`More buttons`}
            footer={
              name === "home"
                ? gt`Buttons that are not on the bar are in its menu. Settings always stays.`
                : gt`Buttons that are not on the bar are in a menu. Some buttons show only in threads that have them, such as Terminal.`
            }
          >
            <View
              ref={(view) => setLane("palette", view)}
              className={cn(
                "min-h-[60px] flex-row flex-wrap gap-2 p-3",
                targetLane === "palette" && "bg-primary/10",
              )}
            >
              {palette.length === 0 ? (
                <Text className="px-1 py-2 text-sm text-foreground-tertiary">
                  {gt`Drag a button here to take it off the bar.`}
                </Text>
              ) : (
                palette.map(paletteChip)
              )}
            </View>
          </ListSection>
          {draggedFace ? (
            <LaneDragOverlay overlay={overlay}>
              <View className="rounded-full bg-grouped-card shadow-md">
                <PaletteFace {...draggedFace} />
              </View>
            </LaneDragOverlay>
          ) : null}
        </View>
        <View className="rounded-full bg-grouped-card">
          <Button
            label={gt`Restore defaults`}
            tone="text"
            fullWidth
            disabled={saved === undefined}
            onPress={() => edit(() => definition.defaults)}
          />
        </View>
      </ScreenScrollView>
    </View>
  );
}

function BarIcon(props: {
  readonly icon: AppSymbolName;
  readonly selected?: boolean;
  /** Drawn for place only: the platform puts it there and it cannot be moved. */
  readonly fixed?: boolean;
}) {
  return (
    <View
      accessibilityElementsHidden={props.fixed}
      importantForAccessibility={props.fixed ? "no-hide-descendants" : undefined}
      className={cn(
        "size-11 items-center justify-center rounded-full",
        props.selected && "bg-primary/20",
      )}
    >
      <SymbolView
        name={props.icon}
        size={21}
        tintColorClassName={props.fixed ? "accent-icon-subtle" : "accent-foreground"}
      />
    </View>
  );
}

function PaletteFace(props: { readonly label: string; readonly icon: AppSymbolName }) {
  return (
    <View className="h-11 flex-row items-center gap-2 rounded-full bg-subtle px-3.5">
      <SymbolView name={props.icon} size={17} tintColorClassName="accent-foreground" />
      <Text className="text-sm text-foreground">{props.label}</Text>
    </View>
  );
}
