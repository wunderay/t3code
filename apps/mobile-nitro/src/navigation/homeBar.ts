import { preferencesAtom } from "../state/preferences.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { makeHomeBar } from "./navigationTabs.ts";

export const { homeBarAtom, holdHomeBar } = makeHomeBar(appAtomRegistry, preferencesAtom);
