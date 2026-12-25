import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, mSource, msg } from "gt-i18n";

import {
  AVAILABLE_CONNECTION_STATE,
  connectionGaveUp,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { type EnvironmentThreadStatus, threadErrorText, type ThreadSyncError } from "./threads.ts";

export type ThreadContentPresentation =
  | { readonly kind: "ready" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "unavailable";
      readonly title: string;
      readonly detail: string;
    };

// Shared so the thread screen's props keep their identity across renders.
export const THREAD_CONTENT_READY: ThreadContentPresentation = { kind: "ready" };
const THREAD_CONTENT_LOADING: ThreadContentPresentation = { kind: "loading" };

/** Whether messages stopped being on their way: a machine that refuses connections retries forever. */
export const createConnectionGaveUpAtom = (
  stateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>,
) =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): boolean =>
      connectionGaveUp(
        AsyncResult.getOrElse(get(stateAtom(environmentId)), () => AVAILABLE_CONNECTION_STATE),
        Option.getOrElse(get.self<boolean>(), () => false),
      ),
    ),
  );

export function projectThreadContentPresentation(
  input: {
    readonly hasDetail: boolean;
    readonly detailError: string | null;
    readonly detailDeleted: boolean;
    readonly connectionState: EnvironmentConnectionPhase;
    readonly connectionGaveUp: boolean;
    readonly resolve?: M;
  },
  m: M = mSource,
): ThreadContentPresentation {
  const resolve = input.resolve ?? m;
  if (input.hasDetail) {
    return THREAD_CONTENT_READY;
  }
  if (input.detailDeleted) {
    return {
      kind: "unavailable",
      title: resolve(msg("Thread unavailable")),
      detail: resolve(msg("This thread was deleted or is no longer available.")),
    };
  }
  if (input.detailError !== null) {
    return {
      kind: "unavailable",
      title: resolve(msg("Could not load conversation")),
      detail: input.detailError,
    };
  }
  if (
    input.connectionState === "connected" ||
    (!input.connectionGaveUp &&
      (input.connectionState === "connecting" || input.connectionState === "reconnecting"))
  ) {
    return THREAD_CONTENT_LOADING;
  }
  return {
    kind: "unavailable",
    title: resolve(msg("Messages not cached")),
    detail: resolve(msg("Reconnect this environment to load the conversation.")),
  };
}

/** What a thread without messages shows: that it has none, that they load, or why they cannot. */
export function createThreadContentAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionStateAtom: Parameters<typeof createConnectionGaveUpAtom>[0];
  readonly connectionPhaseAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  /** Whether the device holds messages of the thread, or has yet to send the thread itself. */
  readonly hasDetailAtom: (ref: ScopedThreadRef) => Atom.Atom<boolean>;
  readonly statusAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadStatus>;
  readonly loadErrorAtom: (ref: ScopedThreadRef) => Atom.Atom<ThreadSyncError | null>;
  readonly resolve: M;
}) {
  const gaveUpAtom = createConnectionGaveUpAtom(input.connectionStateAtom);
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const error = get(input.loadErrorAtom(ref));
      return projectThreadContentPresentation(
        {
          hasDetail: get(input.hasDetailAtom(ref)),
          detailError: error === null ? null : threadErrorText(error, input.resolve),
          detailDeleted: get(input.statusAtom(ref)) === "deleted",
          connectionState:
            get(input.connectionPhaseAtom(ref.environmentId)) ??
            (get(input.catalogValueAtom).isReady ? "available" : "connecting"),
          connectionGaveUp: get(gaveUpAtom(ref.environmentId)),
        },
        input.resolve,
      );
    });
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

export function threadSyncStatusLabel(
  status: EnvironmentThreadStatus,
  presentation: ThreadContentPresentation["kind"],
  hasError: boolean,
  resolve: M = mSource,
): string | null {
  if (status !== "empty" && status !== "cached" && status !== "synchronizing") return null;
  if (presentation === "ready") {
    return hasError ? resolve(msg("Could not sync messages")) : resolve(msg("Syncing messages…"));
  }
  return presentation === "loading" ? resolve(msg("Loading messages…")) : null;
}
