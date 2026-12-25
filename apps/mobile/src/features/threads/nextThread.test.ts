import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  nextThreadCandidates,
  pickNextThread,
  planAdvanceToNextThread,
  registerThreadListOrder,
  threadsListedAfter,
} from "./nextThread";
import type { ThreadListRowItem } from "./threadList";

const NOW = "2026-06-01T12:00:00.000Z";

function thread(id: string, overrides: Partial<EnvironmentThreadShell> = {}) {
  return makeThreadShellFixture({
    environmentId: EnvironmentId.make("env"),
    id: ThreadId.make(id),
    ...overrides,
  });
}

function row(
  shell: EnvironmentThreadShell,
  shape: { readonly variant?: "card" | "slim"; readonly snoozed?: boolean } = {},
): ThreadListRowItem {
  return {
    type: "list-thread",
    key: `list-thread:${shell.environmentId}:${shell.id}`,
    item: {
      thread: shell,
      variant: shape.variant ?? "card",
      snoozed: shape.snoozed ?? false,
      pinned: false,
      wokeAt: null,
      isLast: false,
    },
    snoozeWakeLabelText: undefined,
    timeLabel: "",
    showTrailingDivider: false,
    hasQueuedMessages: false,
    reorderSupported: false,
    canMoveUp: false,
    canMoveDown: false,
  };
}

const ids = (threads: ReadonlyArray<EnvironmentThreadShell> | null) =>
  threads?.map((shell) => String(shell.id)) ?? null;

describe("threadsListedAfter", () => {
  const a = thread("a");
  const b = thread("b");
  const settled = thread("settled");
  const snoozed = thread("snoozed");
  const c = thread("c");
  const items = [
    row(a),
    { type: "list-show-more" as const },
    row(b),
    row(snoozed, { variant: "slim", snoozed: true }),
    row(settled, { variant: "slim" }),
    row(c),
  ];

  it("lists the open threads after the current one without wrapping", () => {
    expect(ids(threadsListedAfter(items, "env:a"))).toEqual(["b", "c"]);
    expect(ids(threadsListedAfter(items, "env:c"))).toEqual([]);
  });

  it("is null when the list does not show the thread", () => {
    expect(threadsListedAfter(items, "env:elsewhere")).toBeNull();
  });
});

describe("pickNextThread", () => {
  it("skips candidates settled, snoozed, archived or gone since the snapshot", () => {
    const live = new Map([
      ["settled", thread("settled", { settledOverride: "settled" })],
      ["snoozed", thread("snoozed", { snoozedUntil: "2026-06-02T00:00:00.000Z" })],
      ["archived", thread("archived", { archivedAt: NOW })],
      ["woken", thread("woken", { snoozedUntil: "2026-06-01T00:00:00.000Z" })],
    ]);
    const candidates = ["gone", "settled", "snoozed", "archived", "woken"].map((id) => thread(id));
    const next = pickNextThread(candidates, (shell) => live.get(String(shell.id)) ?? null, NOW);
    expect(next?.id).toBe("woken");
    expect(pickNextThread(candidates.slice(0, 4), () => null, NOW)).toBeNull();
  });
});

describe("nextThreadCandidates", () => {
  it("prefers the sidebar over Home, whatever order they registered in", () => {
    const home = registerThreadListOrder("home", (key) =>
      threadsListedAfter([row(thread("a")), row(thread("b")), row(thread("from-home"))], key),
    );
    const sidebar = registerThreadListOrder("sidebar", (key) =>
      threadsListedAfter([row(thread("a")), row(thread("from-sidebar"))], key),
    );
    const homeAgain = registerThreadListOrder("home", (key) =>
      threadsListedAfter([row(thread("a")), row(thread("b")), row(thread("from-home"))], key),
    );
    expect(ids(nextThreadCandidates("env:a"))).toEqual(["from-sidebar"]);
    expect(ids(nextThreadCandidates("env:b"))).toEqual(["from-home"]);
    home();
    expect(ids(nextThreadCandidates("env:b"))).toEqual(["from-home"]);
    sidebar();
    homeAgain();
    expect(nextThreadCandidates("env:a")).toEqual([]);
  });
});

describe("planAdvanceToNextThread", () => {
  function plan(input: {
    readonly candidates: ReadonlyArray<EnvironmentThreadShell>;
    readonly live?: ReadonlyMap<string, EnvironmentThreadShell>;
  }) {
    const opened: string[] = [];
    let shown = true;
    let snapshotKey: string | null = null;
    const step = planAdvanceToNextThread("env:a", {
      candidates: (key) => {
        snapshotKey = key;
        return input.candidates;
      },
      watchShownPage: () => () => shown,
      readShell: (shell) => (input.live ? (input.live.get(String(shell.id)) ?? null) : shell),
      now: () => NOW,
      open: (target) =>
        opened.push(target.kind === "thread" ? String(target.thread.id) : "new-task"),
    });
    return {
      step,
      opened,
      snapshotKey: () => snapshotKey,
      leavePage: () => {
        shown = false;
      },
    };
  }

  it("snapshots the list before the send and opens the next thread after it lands", () => {
    const advance = plan({ candidates: [thread("b"), thread("c")] });
    expect(advance.snapshotKey()).toBe("env:a");
    advance.step("message-1");
    expect(advance.opened).toEqual(["b"]);
  });

  it("does not move when the send did not go out", () => {
    const advance = plan({ candidates: [thread("b")] });
    advance.step(null);
    expect(advance.opened).toEqual([]);
  });

  it("does not move once the user has left the page", () => {
    const advance = plan({ candidates: [thread("b")] });
    advance.leavePage();
    advance.step("message-1");
    expect(advance.opened).toEqual([]);
  });

  it("opens a new task when no listed thread still needs attention", () => {
    const advance = plan({
      candidates: [thread("b")],
      live: new Map([["b", thread("b", { settledOverride: "settled" })]]),
    });
    advance.step("message-1");
    expect(advance.opened).toEqual(["new-task"]);
  });
});
