import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { environmentShellWaitAtom, FAILED, UNREACHABLE } from "../../state/shell";
import { REVEAL_CLASS } from "../LoadingGhosts";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { ThreadMessageBars } from "./ThreadMessageBars";

/**
 * For a pane that waits before its chat, and with it the timeline's own status, can mount. It
 * stops when the machine cannot be reached or its list of threads failed to load.
 */
export function LoadingThread({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const wait = useAtomValue(environmentShellWaitAtom(environmentId));
  if (wait === UNREACHABLE) return <UnreachableEnvironmentState />;
  if (wait === FAILED) return null;
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={gt`Loading messages...`}
      className={REVEAL_CLASS}
    >
      <div aria-hidden className="chat-composer-lane pt-4 motion-safe:animate-skeleton">
        <ThreadMessageBars />
      </div>
    </div>
  );
}

export function UnreachableEnvironmentState() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>This thread is on an environment this app is not connected to.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Open Environments</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
