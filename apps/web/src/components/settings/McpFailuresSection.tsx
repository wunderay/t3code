import { useAtomValue } from "@effect/atom-react";
import {
  isMcpFailureDismissed,
  type McpFailure,
} from "@t3tools/client-runtime/mcp-failure-dismissals";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { mcpFailureDismissalsAtom } from "../../state/mcpFailureDismissals";
import { dismissAllAttention } from "../sidebar/dismissAllAttention";
import { Button } from "../ui/button";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsSection } from "./settingsLayout";

/**
 * The servers that failed, one row each. Dismissed ones stay in a fold, because their row can be
 * the only place to sign an agent's own server in.
 */
export function McpFailuresSection({
  environmentId,
  failures,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly failures: ReadonlyArray<McpFailure>;
  /** The row of each failure, in the order of `failures`. */
  readonly children: ReadonlyArray<ReactNode>;
}) {
  const gt = useGT();
  const dismissals = useAtomValue(mcpFailureDismissalsAtom);
  const rows = (dismissed: boolean) =>
    children.filter(
      (_, index) =>
        isMcpFailureDismissed(dismissals, environmentId, failures[index]!) === dismissed,
    );
  const shown = rows(false);
  const dismissed = rows(true);
  return (
    <>
      {shown.length > 0 ? (
        <SettingsSection
          id="mcp-failures"
          title={gt`Needs attention`}
          headerAction={
            <Button size="sm" variant="outline" onClick={dismissAllAttention}>
              <T>Dismiss all</T>
            </Button>
          }
        >
          {shown}
        </SettingsSection>
      ) : null}
      {dismissed.length > 0 ? (
        <FoldedSettingsSection
          id="dismissed-mcp-failures"
          headerPlacement="outside"
          title={gt({ context: "MCP servers whose problem the user dismissed" })`Dismissed`}
        >
          {dismissed}
        </FoldedSettingsSection>
      ) : null}
    </>
  );
}
