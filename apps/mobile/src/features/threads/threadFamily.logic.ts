import type { OrchestrationV2AppThreadLineage, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export type ThreadFamilyRelationship = "root" | "fork" | "subagent" | "sideChat";

export interface ThreadFamilyRow<Thread> {
  readonly thread: Thread;
  readonly depth: number;
  readonly relationship: ThreadFamilyRelationship;
}

/**
 * The family as a tree in reading order: each thread under its parent, siblings oldest first. A
 * thread whose parent is not in the family hangs off the top level, so none is lost.
 */
export function threadFamilyRows<
  Thread extends {
    readonly id: ThreadId;
    readonly lineage: OrchestrationV2AppThreadLineage;
    readonly createdAt: DateTime.Utc;
  },
>(threads: ReadonlyArray<Thread>): ReadonlyArray<ThreadFamilyRow<Thread>> {
  const ids = new Set(threads.map((thread) => thread.id));
  const childrenByParent = new Map<ThreadId | null, Thread[]>();
  for (const thread of threads) {
    const parent = thread.lineage.parentThreadId;
    const key = parent !== null && ids.has(parent) && parent !== thread.id ? parent : null;
    const siblings = childrenByParent.get(key) ?? [];
    siblings.push(thread);
    childrenByParent.set(key, siblings);
  }
  const relationshipOf = (thread: Thread): ThreadFamilyRelationship => {
    if (thread.lineage.sideChat === true) return "sideChat";
    if (thread.lineage.relationshipToParent === "subagent") return "subagent";
    return thread.lineage.parentThreadId === null ? "root" : "fork";
  };
  const rows: ThreadFamilyRow<Thread>[] = [];
  const visited = new Set<ThreadId>();
  const byAge = (a: Thread, b: Thread) =>
    DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt);
  const place = (thread: Thread, depth: number) => {
    if (visited.has(thread.id)) return;
    visited.add(thread.id);
    rows.push({ thread, depth, relationship: relationshipOf(thread) });
    for (const child of [...(childrenByParent.get(thread.id) ?? [])].sort(byAge)) {
      place(child, depth + 1);
    }
  };
  for (const thread of [...(childrenByParent.get(null) ?? [])].sort(byAge)) place(thread, 0);
  // A parent cycle never reaches the top level; its threads still get a row.
  for (const thread of [...threads].sort(byAge)) place(thread, 0);
  return rows;
}
