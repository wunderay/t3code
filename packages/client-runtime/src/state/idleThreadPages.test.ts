import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startIdleThreadPageSaver, threadsThatWentIdle } from "./idleThreadPages.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const environmentId = EnvironmentId.make("environment-1");
const now = "2026-06-01T01:00:00.000Z";

function thread(
  id: string,
  state: "working" | "idle",
  options: {
    readonly run?: string;
    readonly status?: "running" | "waiting";
    readonly hasPendingApprovals?: boolean;
    readonly settled?: boolean;
    readonly snoozedUntil?: string;
  } = {},
) {
  const working = state === "working";
  const runId = RunId.make(options.run ?? "run-1");
  return {
    id: ThreadId.make(id),
    environmentId,
    hasActionableProposedPlan: false,
    hasPendingApprovals: options.hasPendingApprovals ?? false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    settledOverride: options.settled ? ("settled" as const) : null,
    snoozedUntil: options.snoozedUntil ?? null,
    latestRun: {
      runId,
      status: options.status ?? (working ? ("running" as const) : ("completed" as const)),
      requestedAt: null,
      startedAt: null,
      completedAt: working ? null : "2026-06-01T00:30:00.000Z",
      assistantMessageId: null,
    },
    runtime: {
      status: working ? ("running" as const) : ("completed" as const),
      activeRunId: working ? runId : null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-06-01T00:00:00.000Z",
    },
  };
}

const ids = (result: ReturnType<typeof threadsThatWentIdle>) =>
  result.idle.map((ref) => ref.threadId);

describe("threadsThatWentIdle", () => {
  it("returns each finished thread it first sees and each that stopped working since", () => {
    const first = threadsThatWentIdle(
      new Map(),
      [thread("a", "working"), thread("b", "idle")],
      now,
    );
    expect(ids(first)).toEqual(["b"]);

    const second = threadsThatWentIdle(
      first.seen,
      [thread("a", "idle"), thread("b", "idle"), thread("new", "idle")],
      now,
    );
    expect(ids(second)).toEqual(["a", "new"]);

    expect(ids(threadsThatWentIdle(second.seen, [thread("a", "idle")], now))).toEqual([]);
  });

  it("returns a thread that finished while it was off the list, and only then", () => {
    const rows = [thread("a", "working"), thread("b", "idle")];
    const first = threadsThatWentIdle(new Map(), rows, now);
    const away = threadsThatWentIdle(first.seen, [], now);
    const back = [thread("a", "idle"), thread("b", "idle")];
    expect(ids(threadsThatWentIdle(away.seen, back, now))).toEqual(["a"]);
  });

  it("waits for the run to finish while a guest request is pending", () => {
    const first = threadsThatWentIdle(new Map(), [thread("a", "working")], now);
    const waiting = threadsThatWentIdle(
      first.seen,
      [{ ...thread("a", "working"), pendingGuestMessageCount: 1 }],
      now,
    );
    expect(ids(waiting)).toEqual([]);
    expect(ids(threadsThatWentIdle(waiting.seen, [thread("a", "idle")], now))).toEqual(["a"]);
  });

  it("returns an idle thread whose run changed between updates", () => {
    const first = threadsThatWentIdle(new Map(), [thread("a", "idle", { run: "run-1" })], now);
    expect(
      ids(threadsThatWentIdle(first.seen, [thread("a", "idle", { run: "run-2" })], now)),
    ).toEqual(["a"]);
  });

  it("skips settled and snoozed threads", () => {
    const first = threadsThatWentIdle(
      new Map(),
      [thread("settled", "working"), thread("snoozed", "working"), thread("listed", "working")],
      now,
    );
    const second = threadsThatWentIdle(
      first.seen,
      [
        thread("settled", "idle", { settled: true }),
        thread("snoozed", "idle", { snoozedUntil: "2026-06-02T00:00:00.000Z" }),
        thread("listed", "idle"),
      ],
      now,
    );
    expect(ids(second)).toEqual(["listed"]);
  });

  it("returns a paused thread once its run finishes between updates", () => {
    const paused = threadsThatWentIdle(
      new Map(),
      [thread("a", "working", { hasPendingApprovals: true })],
      now,
    );
    const stillPaused = threadsThatWentIdle(
      paused.seen,
      [thread("a", "working", { hasPendingApprovals: true, status: "waiting" })],
      now,
    );
    expect(ids(stillPaused)).toEqual([]);
    expect(ids(threadsThatWentIdle(stillPaused.seen, [thread("a", "idle")], now))).toEqual(["a"]);
  });
});

describe("startIdleThreadPageSaver", () => {
  const row = (...args: Parameters<typeof thread>) =>
    thread(...args) as unknown as EnvironmentThreadShell;
  const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function start(rows: ReadonlyArray<EnvironmentThreadShell>, answers: boolean[] = []) {
    const registry = AtomRegistry.make();
    const threadsAtom = Atom.make(rows);
    const saved: string[] = [];
    const stop = startIdleThreadPageSaver({
      registry,
      threadsAtom,
      save: (ref, pageToken) => {
        saved.push(pageToken === undefined ? `${ref.threadId} working` : ref.threadId);
        return Promise.resolve(answers.shift() ?? true);
      },
    });
    return {
      saved,
      list: (next: ReadonlyArray<EnvironmentThreadShell>) => registry.set(threadsAtom, next),
      stop: () => {
        stop();
        registry.dispose();
      },
    };
  }

  it("saves each finished thread once while rows keep their object, move and leave the list", () => {
    const [a, b, c] = [row("a", "working"), row("b", "working"), row("c", "idle")];
    const saver = start([a, b, c]);
    expect(saver.saved).toEqual(["a working", "b working", "c"]);

    const finishedB = row("b", "idle");
    saver.list([a, finishedB, c]);
    saver.list([finishedB, c]);
    saver.list([c, finishedB]);
    expect(saver.saved.slice(3)).toEqual(["b"]);

    saver.list([c, finishedB, row("a", "idle")]);
    expect(saver.saved.slice(3)).toEqual(["b", "a"]);
    saver.stop();
  });

  it("saves every thread of a long list, and one that could not be saved again later", async () => {
    const saver = start(
      Array.from({ length: 30 }, (_, index) => row(`thread-${index}`, "idle")),
      [false],
    );
    await minutes(0);
    expect(new Set(saver.saved).size).toBe(30);
    await minutes(5);
    expect(saver.saved.slice(30)).toEqual(["thread-0"]);
    saver.stop();
  });

  it("saves a working thread at once and every two minutes until it stops or is gone", async () => {
    const [a, b] = [row("a", "working"), row("b", "working")];
    const saver = start([a, b]);
    expect(saver.saved).toEqual(["a working", "b working"]);
    saver.list([a]);
    await minutes(4);
    expect(saver.saved.slice(2)).toEqual(["a working", "a working"]);
    saver.list([row("a", "idle")]);
    await minutes(12);
    expect(saver.saved.slice(4)).toEqual(["a"]);
    saver.stop();
  });
});
