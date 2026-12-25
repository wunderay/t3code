import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  requiredScopesForServerSettingsPatch,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg } from "gt-react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { newThreadIsolationPatch } from "./newThreadPicks";

type SaveSettings = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly patch: ServerSettingsPatch };
}) => Promise<AtomCommandResult<unknown, unknown>>;

/** Saves the remembered isolation choices as a new thread's own; a failed save is returned. */
export async function saveNewThreadIsolation(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  save: SaveSettings,
): Promise<AtomCommandResult<unknown, unknown> | null> {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (config?.threadIsolation === undefined) return null;
  const patch = newThreadIsolationPatch(
    environmentId,
    threadId,
    config.settings.threadIsolationOverrides[threadId],
  );
  if (patch === null) return null;
  // A thread must not start under the environment's defaults when its remembered
  // restrictions cannot be written.
  if (
    !requiredScopesForServerSettingsPatch(patch).every((scope) =>
      readEnvironmentScope(environmentId, scope),
    )
  ) {
    const m = await getMessages();
    return AsyncResult.failure(
      Cause.fail(new Error(m(msg("This connection lacks permission to change these settings.")))),
    );
  }
  const result = await save({ environmentId, input: { patch } });
  return result._tag === "Failure" ? result : null;
}
