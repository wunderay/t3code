import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  androidIsolationGroup,
  emptyIsolationGroup,
  newIsolationGroupName,
  threadIsolationChoice,
  threadIsolationWrite,
  toggleIsolationGroup,
} from "./threadIsolation.ts";

it("shows an inherited opt-out and keeps an explicit On even with no other changes", () => {
  const root = ThreadId.make("root");
  const parent = ThreadId.make("parent");
  const child = ThreadId.make("child");
  const threads = new Map([
    [child, { lineage: { parentThreadId: parent } }],
    [parent, { lineage: { parentThreadId: root } }],
  ]);
  const choices = { [root]: { disabled: true } } as const;
  expect(threadIsolationChoice(child, choices, threads)).toEqual({ disabled: true });
  expect(threadIsolationChoice(child, { ...choices, [parent]: {} }, threads)).toEqual({});
  const on = threadIsolationWrite({}, parent);
  expect(on).toEqual({});
  expect(threadIsolationWrite({}, undefined)).toEqual({});
  expect(threadIsolationChoice(child, { ...choices, [child]: on! }, threads)).toEqual({});
  expect(threadIsolationWrite({}, null)).toBeNull();
  expect(threadIsolationWrite({ disabled: true }, null)).toEqual({ disabled: true });
  expect(threadIsolationChoice(null, choices, threads)).toBeUndefined();
});

it("switches a group on and off, dropping groups deleted since", () => {
  const groups = { a: emptyIsolationGroup("A"), b: emptyIsolationGroup("B") };
  expect(toggleIsolationGroup(["gone", "a"], "b", groups)).toEqual(["a", "b"]);
  expect(toggleIsolationGroup(["gone", "a", "b"], "a", groups)).toEqual(["b"]);
});

it("numbers a new group while another has its name", () => {
  const groups = { a: emptyIsolationGroup("New group"), b: emptyIsolationGroup("New group 2") };
  expect(newIsolationGroupName("New group", {})).toBe("New group");
  expect(newIsolationGroupName("New group", groups)).toBe("New group 3");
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
