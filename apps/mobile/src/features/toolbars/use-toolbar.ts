import { useAtomValue } from "@effect/atom-react";
import {
  editSavedToolbars,
  threadToolbar,
  type ThreadToolbarItem,
  type ToolbarDefinition,
  type ToolbarName,
} from "@t3tools/client-runtime/toolbars";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Platform } from "react-native";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { HOME_TOOLBAR, type HomeToolbarItem } from "./home-toolbar";

export type ToolbarItem = HomeToolbarItem | ThreadToolbarItem;

export const TOOLBARS = { home: HOME_TOOLBAR, thread: threadToolbar(Platform.OS) };

/** The stored buttons of a customised bar, or undefined while it is the shipped one. */
export function useSavedToolbar(name: ToolbarName) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? preferences.value.toolbars?.[name] : undefined;
}

/** Each edit reads the newest saved bar, so quick changes never undo one another. */
export function useEditToolbar<Item extends ToolbarItem>(
  name: ToolbarName,
  definition: ToolbarDefinition<Item>,
) {
  const save = useAtomCommand(saveMobilePreferences);
  return (change: (layout: ReadonlyArray<Item>) => ReadonlyArray<Item>) =>
    void save({
      transform: (current) => ({
        toolbars: editSavedToolbars(current.toolbars, name, definition, change),
      }),
    });
}
