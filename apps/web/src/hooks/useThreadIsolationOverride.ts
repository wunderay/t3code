import { useAtomValue } from "@effect/atom-react";
import { threadIsolationChoice } from "@t3tools/client-runtime/threadIsolation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { environmentThreadShells } from "../state/threads";
import { useEnvironmentSettings } from "./useSettings";

export function useThreadIsolationOverride({ environmentId, threadId }: ScopedThreadRef) {
  const overrides = useEnvironmentSettings(
    environmentId,
    (settings) => settings.threadIsolationOverrides,
  );
  return useAtomValue(
    environmentThreadShells.environmentThreadIndexAtom(environmentId),
    (threads) => threadIsolationChoice(threadId, overrides, threads),
  );
}
