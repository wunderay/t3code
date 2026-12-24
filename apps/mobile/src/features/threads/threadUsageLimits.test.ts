import { expect, it } from "vite-plus/test";

import {
  openThreadUsageLimits,
  registerThreadUsageLimits,
  subscribeThreadUsageLimits,
} from "./threadUsageLimits";

it("opens the usage limits of the thread whose composer registered", () => {
  const opened: string[] = [];
  const unregister = registerThreadUsageLimits("env:a", () => opened.push("a"));
  openThreadUsageLimits("env:a");
  openThreadUsageLimits("env:b");
  unregister();
  openThreadUsageLimits("env:a");
  expect(opened).toEqual(["a"]);
});

it("keeps a newer registration when an older one for the same thread unregisters", () => {
  const opened: string[] = [];
  const unregisterOld = registerThreadUsageLimits("env:a", () => opened.push("old"));
  const unregisterNew = registerThreadUsageLimits("env:a", () => opened.push("new"));
  unregisterOld();
  openThreadUsageLimits("env:a");
  unregisterNew();
  openThreadUsageLimits("env:a");
  expect(opened).toEqual(["new"]);
});

it("tells subscribers when a thread's usage limits can be opened and when they no longer can", () => {
  let notified = 0;
  const unsubscribe = subscribeThreadUsageLimits(() => notified++);
  const unregister = registerThreadUsageLimits("env:a", () => {});
  expect(notified).toBe(1);
  unregister();
  expect(notified).toBe(2);
  unsubscribe();
  registerThreadUsageLimits("env:a", () => {})();
  expect(notified).toBe(2);
});
