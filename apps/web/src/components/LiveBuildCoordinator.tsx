import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { liveBuildQuestion } from "@t3tools/client-runtime/state/liveBuilds";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthTerminalOperateScope,
  type DesktopBridge,
  type EnvironmentId,
  type LiveBuildAnswerInput,
  type LiveBuildStatus,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { followServedClient } from "../lib/servedClient";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { toastManager } from "./ui/toast";
import { stackedThreadToast } from "./ui/toastHelpers";

/**
 * Asks before a build of T3 Code replaces a running server, says what became of it, and has a
 * browser tab follow the server it came from.
 */
export function LiveBuildCoordinator() {
  const environments = useEnvironmentIdentities();
  const allowed = useEnvironmentsWithScope(environments, AuthTerminalOperateScope);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return (
    <>
      {environments
        .filter(({ environmentId }) => allowed.has(environmentId))
        .map(({ environmentId, label }) => (
          <EnvironmentLiveBuild key={environmentId} environmentId={environmentId} label={label} />
        ))}
      {/* The desktop app swaps its window's client itself: see liveClient.ts there. */}
      {window.desktopBridge || primaryEnvironmentId === null ? null : (
        <TabFollowsServer environmentId={primaryEnvironmentId} />
      )}
    </>
  );
}

const useLiveBuild = (environmentId: EnvironmentId) =>
  AsyncResult.getOrElse(useAtomValue(serverEnvironment.liveBuild(environmentId)), () => null);

function TabFollowsServer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useLiveBuild(environmentId);
  // A restarted server hands over to its stored build again, and names none until that is done.
  if (status === null || status.change?.step === "handover") return null;
  return <TabClient build={status.running?.hash ?? null} />;
}

/** The build whose client this page is known to be. Null: the installed one, or not looked yet. */
export const followed: { build: string | null } = { build: null };

export function TabClient({
  build,
  reload = () => window.location.reload(),
}: {
  readonly build: string | null;
  readonly reload?: () => void;
}) {
  const m = useMessages();
  const showHeld = useEffectEvent(() =>
    toastManager.add(
      stackedThreadToast({
        timeout: 0,
        type: "info",
        title: m(msg("T3 Code was changed")),
        description: m(
          msg("This page reloads once nothing you typed or started here would be lost."),
        ),
        actionProps: { children: m(msg("Reload")), onClick: reload },
      }),
    ),
  );
  const load = useEffectEvent(reload);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- compares this page with its server once per build it reports
  useEffect(() => {
    if (build === followed.build) return;
    let toast: string | undefined;
    const stop = followServedClient({
      onHeld: () => {
        toast = showHeld();
      },
      onDone: () => {
        followed.build = build;
      },
      reload: () => load(),
    });
    return () => {
      stop();
      if (toast !== undefined) toastManager.close(toast);
    };
  }, [build]);
  return null;
}

function EnvironmentLiveBuild(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId, label } = props;
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const status = useLiveBuild(environmentId);
  const send = useAtomCommand(serverEnvironment.answerLiveBuild, { reportFailure: false });
  const answer = (input: LiveBuildAnswerInput) => send({ environmentId, input });
  return (
    <LiveBuildToast
      label={label}
      status={status}
      answer={answer}
      // The desktop app then runs its part of that build, and shows its client in this window.
      allowClient={isPrimary ? window.desktopBridge?.allowClient : undefined}
    />
  );
}

export function LiveBuildToast(props: {
  readonly label: string;
  readonly status: LiveBuildStatus | null;
  readonly answer: (input: LiveBuildAnswerInput) => Promise<AtomCommandResult<void, unknown>>;
  readonly allowClient?: DesktopBridge["allowClient"];
}) {
  const { label, status, answer, allowClient } = props;
  const m = useMessages();
  const shown = useRef<string | null>(null);
  const wasChanging = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and closes an imperative toastManager toast to match the server's change
  useEffect(() => {
    if (status === null) return;
    const show = (options: Parameters<typeof stackedThreadToast>[0]) => {
      shown.current = toastManager.add(stackedThreadToast({ timeout: 0, ...options }));
    };
    if (shown.current !== null) toastManager.close(shown.current);
    shown.current = null;
    const { change, problem } = status;
    const ended = wasChanging.current && change === null;
    wasChanging.current = change !== null;

    if (change?.step === "approval" && change.build !== null) {
      const { hash, clientHash } = change.build;
      const question = liveBuildQuestion(change.build, label, m);
      const respond = async (approve: boolean) => {
        if (shown.current !== null) toastManager.close(shown.current);
        shown.current = null;
        if (approve) {
          void allowClient?.(hash);
          if (clientHash !== undefined) void allowClient?.(clientHash);
        }
        const result = await answer({ hash, approve });
        if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
        show({
          type: "error",
          title: m(msg("Could not answer for the build")),
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
        });
      };
      show({
        type: "warning",
        title: question.title,
        description: question.description,
        actionProps: { children: question.allow, onClick: () => void respond(true) },
        data: {
          hideCopyButton: true,
          secondaryActionProps: { children: question.deny, onClick: () => void respond(false) },
        },
      });
    } else if (ended && problem !== null) {
      show({
        type: "warning",
        title: m(msg`The new build of T3 Code on ${{ environment: label }}`),
        description: problem,
      });
    }
  }, [status, answer, label, m, allowClient]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the imperative toast when the environment goes away
  useEffect(
    () => () => {
      if (shown.current !== null) toastManager.close(shown.current);
    },
    [],
  );

  return null;
}
