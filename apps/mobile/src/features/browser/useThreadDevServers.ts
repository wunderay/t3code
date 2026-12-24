import { useIsFocused } from "@react-navigation/native";
import type { DiscoveredLocalServer, ScopedThreadRef } from "@t3tools/contracts";

import { useAppForeground } from "../../lib/appState";
import { threadDevServersAtom } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { isThreadServer, watchesThreadServers } from "./browserTabs";

const NO_SERVERS: ReadonlyArray<DiscoveredLocalServer> = [];

/** The thread's running dev servers. */
export function useThreadDevServers(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<DiscoveredLocalServer> {
  const watching = watchesThreadServers({
    enabled: threadRef !== null,
    focused: useIsFocused(),
    foreground: useAppForeground(),
  });
  const query = useEnvironmentQuery(
    watching && threadRef !== null ? threadDevServersAtom(threadRef.environmentId) : null,
  );
  if (threadRef === null) return NO_SERVERS;
  return (query.data?.servers ?? NO_SERVERS).filter((server) =>
    isThreadServer(server, threadRef.threadId),
  );
}
