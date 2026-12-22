import { expect, it } from "vite-plus/test";

import {
  androidIsolationGroup,
  emptyIsolationGroup,
  toggleIsolationGroup,
} from "./threadIsolation.ts";

it("switches a group on and off, dropping groups deleted since", () => {
  const groups = { a: emptyIsolationGroup("A"), b: emptyIsolationGroup("B") };
  expect(toggleIsolationGroup(["gone", "a"], "b", groups)).toEqual(["a", "b"]);
  expect(toggleIsolationGroup(["gone", "a", "b"], "a", groups)).toEqual(["b"]);
});

it("starts the Android group from the machine's SDK and a Gradle home of its own", () => {
  const of = (...[os, home]: [Parameters<typeof androidIsolationGroup>[1], string]) => {
    const { readableFolders, writableFolders } = androidIsolationGroup("Android", os, home);
    return [readableFolders[0], ...writableFolders];
  };
  expect(of("windows", "C:\\Users\\me")).toEqual([
    "C:\\Users\\me\\AppData\\Local\\Android\\Sdk",
    "C:\\Users\\me\\.gradle-sandbox",
  ]);
  expect(of("darwin", "/Users/me")).toEqual([
    "/Users/me/Library/Android/sdk",
    "/Users/me/.gradle-sandbox",
  ]);
  expect(of("linux", "/home/me")).toEqual(["/home/me/Android/Sdk", "/home/me/.gradle-sandbox"]);
});
