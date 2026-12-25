import type { LiveBuild, LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import { type M as MessageResolver, msg } from "gt-i18n";

/** What a person is asked before a build of T3 Code replaces a running server. */
export const liveBuildQuestion = (
  { hash, folder }: LiveBuild,
  environment: string,
  resolve: MessageResolver,
) => ({
  title: resolve(msg`Run a new build of T3 Code on ${{ environment }}?`),
  description: resolve(
    msg`It is build ${{ hash: hash.slice(0, 12) }} from ${{ folder }} and can do anything your account can. Agents keep working.`,
  ),
  allow: resolve(msg({ context: "verb, lets a build run" })`Allow`),
  deny: resolve(msg("Deny")),
});

/** What Settings says of a machine's live build; null while the installed version runs alone. */
export const liveBuildView = (status: LiveBuildStatus, resolve: MessageResolver) => {
  const { running, before = null, change, problem, finishing, oldThreads = [] } = status;
  if (running === null && change === null && problem === null && finishing === 0) return null;
  const progress = {
    approval: msg("A new build waits for you to allow it."),
    trial: msg("Trying a new build apart from your work."),
    handover: msg("Changing over. Agents keep working."),
  };
  return {
    title: resolve(
      running === null
        ? msg("The installed version runs")
        : msg`Build ${{ hash: running.hash.slice(0, 12) }} runs`,
    ),
    origin:
      running &&
      resolve(
        before === null
          ? msg`From ${{ folder: running.folder }}. It replaced the installed version.`
          : msg`From ${{ folder: running.folder }}. It replaced build ${{ hash: before.hash.slice(0, 12) }} from ${{ before: before.folder }}.`,
      ),
    progress: change ? resolve(progress[change.step]) : problem,
    finishing:
      oldThreads.length === 0 && finishing > 0 && change === null
        ? resolve(msg("Work that began on the previous code is still finishing"))
        : null,
    rollback: running && {
      label: resolve(msg("Roll back")),
      disabled: change !== null && change.step !== "approval",
    },
    refused: resolve(msg("Could not roll back.")),
    oldThreads: {
      ids: oldThreads,
      title: resolve(msg("Threads still on the previous code")),
      note: resolve(
        msg("Each moves to the running code with its next message, once its agent is done."),
      ),
    },
  };
};
