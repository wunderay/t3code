import {
  isMcpFailureDismissed,
  McpFailureDismissals,
} from "@t3tools/client-runtime/mcp-failure-dismissals";
import * as Atom from "effect/reactivity/Atom";

import { readLocalStorageValue, subscribeLocalStorageKey } from "../hooks/useLocalStorage";
import { mcpFailuresByEnvironmentAtom } from "./presentation";

export const MCP_FAILURE_DISMISSALS_KEY = "t3code:mcp-failure-dismissals";

export const mcpFailureDismissalsAtom = Atom.make((get) => {
  const read = () => readLocalStorageValue(MCP_FAILURE_DISMISSALS_KEY, [], McpFailureDismissals);
  get.addFinalizer(subscribeLocalStorageKey(MCP_FAILURE_DISMISSALS_KEY, () => get.setSelf(read())));
  return read();
}).pipe(Atom.withLabel("web-mcp-failure-dismissals"));

/** The failures notices still show. Pages that fix a server read all of them. */
export const shownMcpFailuresByEnvironmentAtom = Atom.make((get) => {
  const dismissals = get(mcpFailureDismissalsAtom);
  return get(mcpFailuresByEnvironmentAtom).flatMap((entry) => {
    const failures = entry.failures.filter(
      (failure) => !isMcpFailureDismissed(dismissals, entry.environmentId, failure),
    );
    return failures.length > 0 ? [{ ...entry, failures }] : [];
  });
}).pipe(Atom.withLabel("web-shown-mcp-failures"));

export const hasShownMcpFailuresAtom = Atom.make(
  (get) => get(shownMcpFailuresByEnvironmentAtom).length > 0,
);
