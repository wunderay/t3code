import { RefreshIcon } from "~/components/ui/refresh-icon";
import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { T } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { HomeLoading } from "./HomeLoading";
import { NoProjectsHero } from "./NoProjectsHero";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { pickHomeProject } from "../homeDraft";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  readProject,
  useProjects,
  useShellsAnswer,
  useVisibleThreadShells,
} from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironment } from "../state/environments";
import {
  expectsPrimaryEnvironment,
  FAILED,
  UNDISCOVERED,
  useEnvironmentShellHasSnapshot,
} from "../state/shell";

const PRIMARY_STARTUP_TIMEOUT_MS = 5_000;

export function IndexDraftLanding({ holdDraft }: { readonly holdDraft: boolean }) {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const answer = useShellsAnswer();
  const waiting = answer < FAILED;
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const connected = useConnectedEnvironmentIds();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });

  // A linked machine's cache can beat primary discovery. Bound the wait in case
  // discovery fails before the primary even has a connection state.
  const [deadline] = useState(() => deadlineAfter(PRIMARY_STARTUP_TIMEOUT_MS));
  const phase = primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  const waitingForPrimary =
    waiting &&
    !primaryHasSnapshot &&
    (starting || phase === "connected") &&
    expectsPrimaryEnvironment();
  const timedOut = useDeadlinePassed(waitingForPrimary ? deadline : null);

  const homeProject = pickHomeProject({
    projects,
    threads,
    connectedEnvironmentIds: connected,
    primary,
  });
  const mostRecentProject = waitingForPrimary && !timedOut ? null : homeProject;
  const attempt = startState.retryRequest;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a draft thread in the most recent project and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (
      holdDraft ||
      mostRecentProject === null ||
      startedAttemptRef.current === attempt ||
      !isStillOnIndex()
    ) {
      return;
    }
    const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
    if (readProject(projectRef) === null) {
      return;
    }
    startedAttemptRef.current = attempt;
    void handleNewThread(readNewThreadProjectRef(projectRef), { replace: true })
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [attempt, handleNewThread, holdDraft, mostRecentProject]);

  if (mostRecentProject !== null) {
    return startState.failed ? (
      <DraftStartError
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : (
      <HomeLoading />
    );
  }
  // A pending environment cannot prove the workspace is empty, but one never found is not loading.
  if (waiting) return timedOut && answer === UNDISCOVERED ? null : <HomeLoading />;
  return <NoProjectsHero />;
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <HomeLoading>
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>
            <T>Couldn’t start a new thread</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>The project is still available. Try opening the draft again.</T>
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              <T>Try again</T>
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </HomeLoading>
  );
}
