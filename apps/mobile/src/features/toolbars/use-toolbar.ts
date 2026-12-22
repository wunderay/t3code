import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Platform } from "react-native";

import type { ToolbarName } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { HOME_TOOLBAR, type HomeToolbarItem } from "./home-toolbar";
import {
  resolveToolbar,
  storedToolbar,
  threadToolbar,
  type ThreadToolbarItem,
  type ToolbarDefinition,
} from "./toolbar-model";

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
      transform: (current) => {
        const saved = current.toolbars?.[name];
        const stored = storedToolbar(definition, change(resolveToolbar(definition, saved)));
        return { toolbars: { ...current.toolbars, [name]: stored } };
      },
    });
}
