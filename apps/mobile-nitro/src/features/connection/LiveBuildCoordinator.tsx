import { useAtomValue } from "@effect/atom-react";
import { liveBuildQuestion } from "@t3tools/client-runtime/state/liveBuilds";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent } from "react";

import { m } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { alert, showAlert } from "../../ui/uikit.ts";

/** Asks before a build of T3 Code replaces a server this phone may use the terminal of. */
export function LiveBuildCoordinator() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  return [...presentations].map(([environmentId, { entry }]) => (
    <LiveBuildPrompt key={environmentId} environmentId={environmentId} label={entry.target.label} />
  ));
}

function LiveBuildPrompt(props: { readonly environmentId: EnvironmentId; readonly label: string }) {
  const { environmentId, label } = props;
  const allowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const change = useAtomValue(
    serverEnvironment.liveBuild(environmentId),
    (result) => AsyncResult.getOrElse(result, () => null)?.change ?? null,
  );
  const build = allowed && change?.step === "approval" ? change.build : null;
  const request = build && `${build.hash} ${change?.asked}`;

  const ask = useEffectEvent(async () => {
    if (build === null) return;
    const question = liveBuildQuestion(build, label, m);
    const choice = await showAlert(question.title, question.description, [
      { title: question.deny },
      { title: question.allow },
    ]);
    // Closed on Android without an answer. Applying the build again asks again.
    if (choice < 0) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.answerLiveBuild,
      { environmentId, input: { hash: build.hash, approve: choice === 1 } },
      { reportFailure: false },
    );
    if (result._tag === "Success") return;
    alert(m(msg("Could not answer for the build")), m(msg("It may have been answered elsewhere.")));
  });
  useEffect(() => {
    if (request !== null) void ask();
  }, [request]);

  return null;
}
