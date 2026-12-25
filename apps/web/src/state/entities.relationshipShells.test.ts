import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { selectThreadRelationshipShells, createRemoteTaskThreadsAtom } from "./entities";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

const shell = (id: string, parentThreadId: string | null = null) =>
  ({
    id,
    forkedFrom: null,
    lineage: { parentThreadId, relationshipToParent: parentThreadId === null ? null : "fork" },
  }) as unknown as OrchestrationV2ThreadShell;

const threadId = "current" as OrchestrationV2ThreadShell["id"];

describe("selectThreadRelationshipShells", () => {
  it("keeps the thread, its parent, its children and the threads its projection names", () => {
    const threads = [
      shell("current", "parent"),
      shell("parent"),
      shell("child", "current"),
      shell("subagent-child"),
      shell("workflow-member"),
      shell("transfer-source"),
      shell("unrelated"),
      shell("grandchild", "child"),
    ];
    const projection = {
      thread: threads[0],
      subagents: [
        {
          childThreadId: "subagent-child",
          workflow: { agents: [{ childThreadId: "workflow-member" }, {}] },
        },
        { childThreadId: null },
      ],
      contextTransfers: [{ sourceThreadId: "transfer-source", targetThreadId: "current" }],
    } as unknown as Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "subagents" | "contextTransfers"
    >;

    expect(
      selectThreadRelationshipShells(threadId, projection, threads).map((thread) => thread.id),
    ).toEqual([
      "current",
      "parent",
      "child",
      "subagent-child",
      "workflow-member",
      "transfer-source",
    ]);
  });
});

it("keeps a linked thread's known title while a longer list is looked up", () => {
  const environmentId = EnvironmentId.make("linked");
  const child = (id: string) => ({ environmentId, threadId: ThreadId.make(id) });
  const tasksOf = (ids: ReadonlyArray<string>) => ids.map((id) => ({ remoteChild: child(id) }));
  const tasks = Atom.make(tasksOf(["a", "b"]));
  const shellA = Atom.make<{ title: string; source: OrchestrationV2ThreadShell } | null>(null);
  const unlisted = Atom.make(null);
  const phase = Atom.make("connected");
  const answer = Atom.family((_threadIds: string) =>
    Atom.make<AsyncResult.AsyncResult<Record<string, string>>>(AsyncResult.initial(true)),
  );
  const threads = createRemoteTaskThreadsAtom({
    tasks,
    shell: (ref) => (ref.threadId === "a" ? shellA : unlisted),
    connectionPhase: () => phase,
    titles: ({ input }) => answer(input.threadIds.join()),
  });
  const registry = AtomRegistry.make();
  using _mounted = { [Symbol.dispose]: registry.mount(threads) };
  const titles = () => [...registry.get(threads).values()].map(({ title }) => title);

  registry.set(answer("a,b"), AsyncResult.success({ a: "Renamed A", b: "Renamed B" }));
  expect(titles()).toEqual(["Renamed A", "Renamed B"]);
  registry.set(tasks, tasksOf(["a", "b", "c"]));
  expect(titles()).toEqual(["Renamed A", "Renamed B"]);
  registry.set(answer("a,b,c"), AsyncResult.success({ a: "A again", b: "B", c: "C" }));
  expect(titles()).toEqual(["A again", "B", "C"]);

  // A deleted thread is not in the answer; a disconnected environment is not asked.
  registry.set(answer("a,b,c"), AsyncResult.success({ a: "A again", c: "C" }));
  expect(titles()).toEqual(["A again", "C"]);
  registry.set(phase, "disconnected");
  registry.set(answer("a,b,c"), AsyncResult.success({ a: "Not asked", c: "C" }));
  expect(titles()).toEqual(["A again", "C"]);
  registry.set(phase, "connected");

  // Once the thread is listed here, its shell also says when it was active.
  const activeAt = DateTime.makeUnsafe("2026-01-02T00:00:00Z");
  registry.set(shellA, {
    title: "Live A",
    source: { ...shell("a"), latestUserMessageAt: activeAt },
  });
  const threadA = () => registry.get(threads).get(threadKey(child("a")));
  expect(threadA()).toEqual({ title: "Live A", activeAt });
  registry.set(shellA, null);
  expect(threadA()).toEqual({ title: "Not asked", activeAt });
});
