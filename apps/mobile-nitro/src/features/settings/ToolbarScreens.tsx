import { useAtomValue } from "@effect/atom-react";
import {
  dropToolbarRow,
  editSavedToolbars,
  resolveToolbar,
  THREAD_TOOLBAR_CATALOG,
  toolbarMoves,
  toolbarPalette,
  type ThreadToolbarItem,
  type ToolbarDefinition,
  type ToolbarName,
} from "@t3tools/client-runtime/toolbars";
import { themeFillOn } from "@t3tools/shared/mobileTheme";
import type { Msg } from "gt-i18n";
import { msg } from "gt-i18n";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { AnimationCurve, Text, View, type ViewRef } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { holdHomeBar } from "../../navigation/homeBar.ts";
import {
  arrangeHomeToolbar,
  HOME_TOOLBAR,
  HOME_TOOLBAR_CATALOG,
} from "../../navigation/navigationTabs.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { Button } from "../../ui/Button.tsx";
import { DragHandle } from "../../ui/DragHandle.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import { threadDragGapOffset } from "../home/threadDragGap.ts";
import { useThreadContentInsets } from "../thread/embedWidth.ts";
import { splitThreadBar, THREAD_TOOLBAR } from "../thread/threadToolbar.ts";
import { Note, SettingsPage } from "./controls.tsx";

const ROW_HEIGHT = 56;

type Change<Item extends string> = (layout: ReadonlyArray<Item>) => ReadonlyArray<Item>;

function save<Item extends string>(
  name: ToolbarName,
  definition: ToolbarDefinition<Item>,
  change: Change<Item>,
): void {
  const { toolbars } = readPreferences();
  void savePreferences({ toolbars: editSavedToolbars(toolbars, name, definition, change) });
}

export function HomeToolbarScreen() {
  const m = useMessages();
  const saved = useAtomValue(preferencesAtom, (prefs) => prefs.toolbars.home);
  useEffect(holdHomeBar, []);
  const layout = resolveToolbar(HOME_TOOLBAR, saved);
  const { offBar } = arrangeHomeToolbar(saved);
  return (
    <ToolbarEditor
      definition={HOME_TOOLBAR}
      layout={layout}
      catalog={HOME_TOOLBAR_CATALOG}
      crowdedOut={offBar.filter((item) => layout.includes(item))}
      crowdedNote={m(msg("No room on the bar, so at the top of Settings"))}
      footer={m(
        msg(
          "Buttons that are not on the bar are at the top of Settings, which always stays. The bar changes when you close this page.",
        ),
      )}
      onChange={(change) => save("home", HOME_TOOLBAR, change)}
    />
  );
}

export function ThreadToolbarScreen() {
  const m = useMessages();
  const saved = useAtomValue(preferencesAtom, (prefs) => prefs.toolbars.thread);
  const hasDevin = useAtomValue(environmentServerConfigsAtom, (configs) =>
    [...configs.values()].some((config) => config.availableEditors.includes("devin")),
  );
  const { contentWidth } = useThreadContentInsets();
  const layout = resolveToolbar(THREAD_TOOLBAR, saved);
  const isAvailable = (item: ThreadToolbarItem) => item !== "devin" || hasDevin;
  const { overflow } = splitThreadBar(Platform.OS, saved, isAvailable, contentWidth);
  return (
    <ToolbarEditor
      definition={THREAD_TOOLBAR}
      layout={layout}
      catalog={THREAD_TOOLBAR_CATALOG}
      isAvailable={isAvailable}
      crowdedOut={overflow.filter((item) => layout.includes(item))}
      crowdedNote={m(msg("May not fit on the bar, then in a menu"))}
      footer={m(
        msg(
          "Buttons that are not on the bar are in a menu. Some buttons show only in threads that have them, such as Terminal.",
        ),
      )}
      onChange={(change) => save("thread", THREAD_TOOLBAR, change)}
    />
  );
}

function ToolbarEditor<Item extends string>(props: {
  readonly definition: ToolbarDefinition<Item>;
  readonly layout: ReadonlyArray<Item>;
  readonly catalog: Readonly<Record<Item, { readonly label: string | Msg; readonly icon: string }>>;
  readonly isAvailable?: (item: Item) => boolean;
  /** Buttons put on the bar that it has no room for. */
  readonly crowdedOut: ReadonlyArray<Item>;
  readonly crowdedNote: string;
  readonly footer: string;
  readonly onChange: (change: Change<Item>) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { definition, layout, onChange } = props;
  const isAvailable = (item: Item) => props.isAvailable?.(item) ?? true;
  const shown = layout.filter(isAvailable);
  // Null is the heading between the bar's buttons and the others.
  const rows = [...shown, null, ...toolbarPalette(definition, layout).filter(isAvailable)];
  const [drag, setDrag] = useState<{ readonly item: Item; readonly to: number } | null>(null);
  const containerRef = useRef<ViewRef | null>(null);
  const views = useRef(new Map<Item, ViewRef>());
  const target = useRef(0);
  const from = drag === null ? -1 : rows.indexOf(drag.item);

  const rowOf = (item: Item, index: number) => {
    const label = m(props.catalog[item].label);
    const moves = toolbarMoves(definition, shown, item);
    const faces = {
      add: { title: m(msg`Add ${{ item: label }}`), icon: "plus" },
      left: { title: m(msg("Move up")), icon: "arrow.up" },
      right: { title: m(msg("Move down")), icon: "arrow.down" },
      remove: { title: m(msg`Remove ${{ item: label }}`), icon: "minus" },
    };
    const toggle = moves.find(({ move }) => move === "add" || move === "remove");
    return (
      <>
        <Icon name={props.catalog[item].icon} size={20} color={theme.icon} />
        <View layout={{ flex: 1, gap: 2 }}>
          <Text fontSize={16} color={theme.foreground} numberOfLines={1} iosRenderer="core-text">
            {label}
          </Text>
          {props.crowdedOut.includes(item) ? (
            <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
              {props.crowdedNote}
            </Text>
          ) : null}
        </View>
        {toggle === undefined ? null : (
          <Pressable
            onPress={() => onChange(toggle.apply)}
            layout={{ width: 34, height: 34, justifyContent: "center", alignItems: "center" }}
            style={{ background: themeFillOn(theme.groupedCard), cornerRadius: 17 }}
          >
            <Icon name={faces[toggle.move].icon} size={15} color={theme.foreground} />
          </Pressable>
        )}
        <DragHandle
          disabled={item === definition.last}
          containerRef={containerRef}
          onStart={() => {
            impactHaptic();
            target.current = index;
            setDrag({ item, to: index });
          }}
          onMove={(y) => {
            // Above the rows it passes.
            views.current.get(item)?.setTranslation(0, y, 1);
            const to = Math.max(0, Math.min(rows.length - 1, index + Math.round(y / ROW_HEIGHT)));
            if (to === target.current) return;
            target.current = to;
            setDrag({ item, to });
          }}
          onEnd={(cancelled) => {
            setDrag(null);
            if (cancelled || target.current === index) return;
            onChange((current) => dropToolbarRow(definition, current, rows, item, target.current));
          }}
          menuItems={moves.map(({ move }) => ({
            id: move,
            title: faces[move].title,
            systemImage: faces[move].icon,
          }))}
          onMenuSelect={(id) => {
            const move = moves.find((candidate) => candidate.move === id);
            if (move !== undefined) onChange(move.apply);
          }}
        />
      </>
    );
  };

  return (
    <>
      {Platform.OS === "ios" ? <NavigationBar itemStyle="standard" /> : null}
      <SettingsPage>
        <Note>
          {m(
            msg(
              "Drag a button by its handle to move it, put it on the bar or take it off. Hold the handle to do the same from a menu.",
            ),
          )}
        </Note>
        <GroupedSection title={m(msg("On the bar"))} footer={props.footer}>
          <View ref={containerRef}>
            {rows.map((item, index) => (
              <ToolbarRow
                key={item ?? "heading"}
                onView={(view) => {
                  if (item === null) return;
                  if (view === null) views.current.delete(item);
                  else views.current.set(item, view);
                }}
                dragging={drag !== null}
                lifted={index === from}
                offset={
                  drag === null
                    ? 0
                    : threadDragGapOffset(
                        index * ROW_HEIGHT,
                        from * ROW_HEIGHT,
                        ROW_HEIGHT,
                        (drag.to > from ? drag.to + 1 : drag.to) * ROW_HEIGHT,
                      )
                }
              >
                {item === null ? (
                  <Text fontSize={13} fontWeight="medium" color={theme.muted}>
                    {m(msg("More buttons"))}
                  </Text>
                ) : (
                  rowOf(item, index)
                )}
              </ToolbarRow>
            ))}
          </View>
        </GroupedSection>
        <Button
          label={m(msg("Restore defaults"))}
          tone="secondary"
          disabled={
            layout.length === definition.defaults.length &&
            layout.every((item, index) => item === definition.defaults[index])
          }
          onPress={() => onChange(() => definition.defaults)}
        />
      </SettingsPage>
    </>
  );
}

function ToolbarRow(props: {
  readonly onView: (view: ViewRef | null) => void;
  readonly dragging: boolean;
  /** The dragged row, which follows the finger. */
  readonly lifted: boolean;
  readonly offset: number;
  readonly children: ReactNode;
}) {
  const viewRef = useRef<ViewRef | null>(null);
  const theme = useTheme();
  const { dragging, lifted, offset, onView } = props;
  useEffect(() => {
    const view = viewRef.current;
    if (view === null || lifted) return;
    if (dragging) {
      view.animate(0.16, AnimationCurve.EaseOut, () => view.setTranslation(0, offset, 0));
    } else {
      view.setTranslation(0, 0, 0);
    }
  }, [dragging, lifted, offset]);
  return (
    <View
      ref={(view) => {
        viewRef.current = view;
        onView(view);
      }}
      layout={{
        height: ROW_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingLeft: 18,
        paddingRight: 6,
      }}
      style={{
        background: lifted ? themeFillOn(theme.groupedCard) : undefined,
        cornerRadius: 18,
      }}
    >
      {props.children}
    </View>
  );
}
