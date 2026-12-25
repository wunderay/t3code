import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { McpStartupFailure } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";

/** One MCP server's sign-in or start failure, hidden on this device. */
export const McpFailureDismissal = Schema.Struct({
  environmentId: Schema.String,
  /** The server, the agent it failed in and the kind of problem. */
  problem: Schema.String,
  /** When it last began failing; 0 from a server that does not send it. */
  since: Schema.Number,
});
export type McpFailureDismissal = typeof McpFailureDismissal.Type;

export const McpFailureDismissals = Schema.Array(McpFailureDismissal);
export type McpFailureDismissals = typeof McpFailureDismissals.Type;

export type McpFailure = McpStartupFailure & { readonly instanceId: ProviderInstanceId };

const problemOf = ({ instanceId, definedBy, projectId, name, signIn }: McpFailure) =>
  JSON.stringify([
    instanceId,
    definedBy,
    projectId,
    name,
    signIn === undefined ? "failed" : "sign-in",
  ]);

/** A dismissal covers one failure until it ends: the server failing again after working shows. */
export const isMcpFailureDismissed = (
  dismissals: McpFailureDismissals,
  environmentId: EnvironmentId,
  failure: McpFailure,
): boolean => {
  const problem = problemOf(failure);
  return dismissals.some(
    (dismissal) =>
      dismissal.environmentId === environmentId &&
      dismissal.problem === problem &&
      (failure.since ?? 0) <= dismissal.since,
  );
};

export function dismissMcpFailures(
  dismissals: McpFailureDismissals,
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly failures: ReadonlyArray<McpFailure>;
  }>,
): McpFailureDismissals {
  const next = new Map(
    dismissals.map((entry) => [JSON.stringify([entry.environmentId, entry.problem]), entry]),
  );
  for (const { environmentId, failures } of environments) {
    for (const failure of failures) {
      const problem = problemOf(failure);
      next.set(JSON.stringify([environmentId, problem]), {
        environmentId,
        problem,
        since: failure.since ?? 0,
      });
    }
  }
  return [...next.values()];
}
