import {
  createFilesystemEnvironmentAtoms,
  resolveFilesystemReadAccess,
} from "@t3tools/client-runtime/state/filesystem";
import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import type { MessageResolver } from "../i18n/messages";
import { environmentPresentations, useEnvironmentConnection } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { environmentSession, useEnvironmentScope } from "./session";

export const filesystemEnvironment = createFilesystemEnvironmentAtoms(connectionAtomRuntime);

const NO_PHASE_ATOM = Atom.make(undefined);

/** Whether a host file can be opened: by the host, or from this device's copies while it is away. */
export function useCanOpenHostFiles(environmentId: EnvironmentId | null): boolean {
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const phase = useAtomValue(
    environmentId === null
      ? NO_PHASE_ATOM
      : environmentPresentations.connectionPhaseAtom(environmentId),
  );
  return canReadFiles || (phase !== undefined && phase !== "connected");
}

export function useFilesystemReadAccess(
  environmentId: EnvironmentId | null,
  providedResolve?: MessageResolver,
) {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  const session = useEnvironmentQuery(
    environmentId === null ? null : environmentSession.sessionStateAtom(environmentId),
    resolve,
  );
  const environment = useEnvironmentConnection(environmentId);
  return resolveFilesystemReadAccess(
    {
      isCatalogReady: environment.isReady,
      connection: environment.connection,
      session: session.data,
      sessionError: session.error,
    },
    resolve,
  );
}
