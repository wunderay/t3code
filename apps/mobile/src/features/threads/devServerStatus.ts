import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { msg, part, plural, type M } from "gt-react-native";

/** The status line's dev server label, only while no agent task runs: the line's Stop ends tasks, not servers. */
export function devServerStatusLabel(
  servers: ReadonlyArray<Pick<DiscoveredLocalServer, "port">>,
  agentWorkRunning: boolean,
  resolve: M,
): string | null {
  const [only] = servers;
  if (agentWorkRunning || only === undefined) return null;
  const count = servers.length;
  return count === 1
    ? resolve(msg`Running · ${{ label: `localhost:${only.port}` }}`)
    : resolve(
        msg`${plural(
          { count },
          {
            one: part`Running ${{ count }} dev server`,
            other: part`Running ${{ count }} dev servers`,
          },
        )}`,
      );
}
