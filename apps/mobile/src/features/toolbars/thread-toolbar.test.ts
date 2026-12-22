import { expect, it, vi } from "vite-plus/test";

import { arrangeThreadToolbar, threadToolbarButtons } from "./thread-toolbar";

const onPress = vi.fn<() => void>();

const phone = { contentPaneWidth: 300, auxiliaryPaneVisible: false, auxiliaryPaneWidth: null };

it("puts a button that is off the thread bar, or has no room, in the overflow menu", () => {
  const threadMenu = [
    { id: "thread-find", title: "Find in thread", icon: "magnifyingglass", onPress },
    { id: "thread-family", title: "Thread family", onPress },
    { id: "thread-devices", title: "Devices", disabled: true, onPress },
    { id: "thread-from-upstream", title: "New upstream action", onPress },
  ];
  const { buttons, overflow } = arrangeThreadToolbar({
    saved: ["find", "terminal", "files", "family"],
    buttons: {
      ...threadToolbarButtons([
        { id: "git-status", title: "main", onPress },
        { id: "git-review", title: "Review changes", onPress },
        ...threadMenu,
      ]),
      files: { accessibilityLabel: "Open files", icon: "folder", onPress },
      git: {
        title: "Git controls",
        icon: "point.topleft.down.curvedto.point.bottomright.up",
        items: [],
      },
    },
    threadMenu,
    platform: "android",
    panes: phone,
  });
  expect(buttons).toMatchObject([
    { accessibilityLabel: "Find in thread" },
    { accessibilityLabel: "Open files" },
    { accessibilityLabel: "Thread family" },
  ]);
  // Review stays in the Git menu, which is here too. An item with no button of its own stays.
  expect(overflow).toMatchObject([
    { id: "git", title: "Git controls", items: [] },
    { id: "devices", title: "Devices", disabled: true },
    { id: "thread-from-upstream" },
  ]);
  expect(overflow).toHaveLength(3);
});

it("keeps Pin on the bar once the thread is pinned and the action is Unpin", () => {
  const { buttons } = arrangeThreadToolbar({
    saved: ["pin"],
    buttons: threadToolbarButtons([{ id: "unpinThread", title: "Unpin", onPress }]),
    threadMenu: [],
    platform: "android",
    panes: phone,
  });
  expect(buttons).toMatchObject([{ accessibilityLabel: "Unpin" }]);
});
