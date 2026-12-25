import { useAtomValue } from "@effect/atom-react";
import { liveBuildQuestion } from "@t3tools/client-runtime/state/liveBuilds";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

/** Asks before a build of T3 Code replaces a server this phone may use the terminal of. */
export function LiveBuildCoordinator() {
  const { environments } = useEnvironments();
  const allowed = useEnvironmentsWithScope(environments, AuthTerminalOperateScope);
  return environments
    .filter(({ environmentId }) => allowed.has(environmentId))
    .map(({ environmentId, label }) => (
      <LiveBuildPrompt key={environmentId} environmentId={environmentId} label={label} />
    ));
}

function LiveBuildPrompt(props: { readonly environmentId: EnvironmentId; readonly label: string }) {
  const { environmentId } = props;
  const m = useMessages();
  const status = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.liveBuild(environmentId)),
    () => null,
  );
  const answer = useAtomCommand(serverEnvironment.answerLiveBuild, { reportFailure: false });
  const build = status?.change?.step === "approval" ? status.change.build : null;
  const hash = build?.hash;

  const ask = useEffectEvent(() => {
    if (!build) return;
    const question = liveBuildQuestion(build, props.label, m);
    const respond = (approve: boolean) => () =>
      void answer({ environmentId, input: { hash: build.hash, approve } }).then((result) => {
        if (result._tag === "Success") return;
        Dialog.alert(
          m(msg("Could not answer for the build")),
          m(msg("It may have been answered elsewhere.")),
          [{ text: m(msg("OK")) }],
        );
      });
    Dialog.alert(
      question.title,
      question.description,
      [
        { text: question.deny, onPress: respond(false) },
        { text: question.allow, onPress: respond(true) },
      ],
      { cancelable: false },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new request on the server's stream opens a native alert
  useEffect(() => {
    if (hash !== undefined) ask();
  }, [hash]);

  return null;
}
