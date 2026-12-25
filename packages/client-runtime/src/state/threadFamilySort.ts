import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThreadLineage,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-i18n";

export const ThreadFamilySort = Schema.Literals(["newest", "oldest", "active", "name", "tree"]);
export type ThreadFamilySort = typeof ThreadFamilySort.Type;
export const DEFAULT_THREAD_FAMILY_SORT: ThreadFamilySort = "newest";

export const THREAD_FAMILY_SORT_LABELS = {
  newest: msg("Newest first"),
  oldest: msg("Oldest first"),
  active: msg("Recently active"),
  name: msg({ context: "sort order" })`Name`,
  tree: msg("Family tree"),
} as const satisfies Record<ThreadFamilySort, string | Msg>;

export interface ThreadFamilySortKey {
  readonly id: string;
  readonly title: string;
  /** Unknown until the thread's shell has loaded; such a thread comes last. */
  readonly createdAt: DateTime.Utc | null;
  readonly activeAt: DateTime.Utc | null;
  /** Rows with a rank stay above those without one in every order, the lowest rank first. */
  readonly pinRank?: number | undefined;
}

type ActivityTimes = Pick<
  OrchestrationV2ThreadShell,
  | "latestUserMessageAt"
  | "latestRunRequestedAt"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
  | "updatedAt"
>;

/** `resolveThreadActivityTimestamp` for a shell as the server sends it. */
export function threadShellActiveAt(thread: ActivityTimes): DateTime.Utc {
  const times = [
    thread.latestUserMessageAt,
    thread.latestRunRequestedAt,
    thread.latestRunStartedAt,
    thread.latestRunCompletedAt,
  ].filter((time) => time != null);
  return times.length === 0 ? thread.updatedAt : times.reduce(DateTime.max);
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** `tree` orders siblings, newest first. Ids settle equal times, so a refresh moves nothing. */
export function sortThreadFamily<Row>(
  rows: ReadonlyArray<Row>,
  sort: ThreadFamilySort,
  keyOf: (row: Row) => ThreadFamilySortKey,
): Row[] {
  const direction = sort === "oldest" ? 1 : -1;
  return rows
    .map((row) => {
      const key = keyOf(row);
      const time = sort === "active" ? key.activeAt : key.createdAt;
      return {
        row,
        key,
        pinRank: key.pinRank ?? Infinity,
        time: time === null ? null : DateTime.toEpochMillis(time),
      };
    })
    .sort((left, right) => {
      if (left.pinRank !== right.pinRank) return left.pinRank - right.pinRank;
      const name = sort === "name" ? byName.compare(left.key.title, right.key.title) : 0;
      if (name !== 0) return name;
      if (left.time !== right.time) {
        if (left.time === null) return 1;
        if (right.time === null) return -1;
        return (left.time - right.time) * direction;
      }
      return left.key.id < right.key.id ? -1 : left.key.id > right.key.id ? 1 : 0;
    })
    .map(({ row }) => row);
}

export type ThreadFamilyRelationship = "root" | "fork" | "subagent" | "sideChat";

type FamilyThread = ActivityTimes & {
  readonly id: ThreadId;
  readonly title: string;
  readonly lineage: OrchestrationV2AppThreadLineage;
  readonly createdAt: DateTime.Utc;
};

export interface ThreadFamilyRow<Thread> {
  readonly thread: Thread;
  /** 0 in every order but `tree`. */
  readonly depth: number;
  readonly relationship: ThreadFamilyRelationship;
  /** Null when it is not in the family, such as an archived one. */
  readonly parent: Thread | null;
  /** The time the row is placed by, else the thread's creation, as an ISO date. */
  readonly time: string;
}

const relationshipOf = ({ lineage }: FamilyThread): ThreadFamilyRelationship => {
  if (lineage.sideChat === true) return "sideChat";
  if (lineage.relationshipToParent === "subagent") return "subagent";
  return lineage.parentThreadId === null ? "root" : "fork";
};

/** Every thread of the family once: a flat list, or for `tree` each thread under its parent. */
export function threadFamilyRows<Thread extends FamilyThread>(
  threads: ReadonlyArray<Thread>,
  sort: ThreadFamilySort,
): ReadonlyArray<ThreadFamilyRow<Thread>> {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const parentOf = (thread: Thread) => {
    const parentId = thread.lineage.parentThreadId;
    return parentId === null || parentId === thread.id ? null : (byId.get(parentId) ?? null);
  };
  const rowOf = (thread: Thread, depth: number): ThreadFamilyRow<Thread> => ({
    thread,
    depth,
    relationship: relationshipOf(thread),
    parent: parentOf(thread),
    time: DateTime.formatIso(sort === "active" ? threadShellActiveAt(thread) : thread.createdAt),
  });
  const ordered = sortThreadFamily(threads, sort, (thread) => ({
    id: thread.id,
    title: thread.title,
    createdAt: thread.createdAt,
    activeAt: threadShellActiveAt(thread),
    // The tree starts at its root, also when a thread whose parent is gone is newer.
    pinRank: sort === "tree" && thread.lineage.parentThreadId === null ? 0 : undefined,
  }));
  if (sort !== "tree") return ordered.map((thread) => rowOf(thread, 0));

  const childrenByParent = new Map<ThreadId | null, Thread[]>();
  for (const thread of ordered) {
    const key = parentOf(thread)?.id ?? null;
    const siblings = childrenByParent.get(key);
    if (siblings === undefined) childrenByParent.set(key, [thread]);
    else siblings.push(thread);
  }
  const rows: ThreadFamilyRow<Thread>[] = [];
  const visited = new Set<ThreadId>();
  const place = (thread: Thread, depth: number) => {
    if (visited.has(thread.id)) return;
    visited.add(thread.id);
    rows.push(rowOf(thread, depth));
    for (const child of childrenByParent.get(thread.id) ?? []) place(child, depth + 1);
  };
  for (const thread of childrenByParent.get(null) ?? []) place(thread, 0);
  // A parent cycle never reaches the top level; its threads still get a row.
  for (const thread of ordered) place(thread, 0);
  return rows;
}
