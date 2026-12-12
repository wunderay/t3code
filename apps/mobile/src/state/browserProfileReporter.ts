import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { watchBrowserProfileSessions } from "./browserProfileSessions";
import { mobilePreferencesAtom } from "./preferences";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { previewEnvironment } from "./preview";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

// A server unregisters this client's profiles when its socket closes, even if the next socket uses the same credentials.
const browserSessions = Atom.make((get) => {
  const active = new Map<EnvironmentId, number>();
  if (!AsyncResult.isSuccess(get(mobilePreferencesAtom))) return active;
  for (const id of get(connectedEnvironmentIdsAtom)) {
    if (!get(serverEnvironment.configValueAtom(id))?.environment.capabilities.serverBrowser)
      continue;
    if (!sessionHasScope(get(environmentSession.sessionStateAtom(id)), AuthPreviewOperateScope))
      continue;
    const generation = get(environmentCatalog.sessionGenerationAtom(id));
    if (generation > 0) active.set(id, generation);
  }
  return active;
});

export function installBrowserProfileReporting() {
  return watchBrowserProfileSessions(appAtomRegistry, browserSessions, (environmentId) => {
    const saved = appAtomRegistry.get(mobilePreferencesAtom);
    const input = AsyncResult.isSuccess(saved)
      ? saved.value.browserProfilesByEnvironment?.[environmentId]
      : undefined;
    if (input)
      void runAtomCommand(
        appAtomRegistry,
        previewEnvironment.reportProfiles,
        { environmentId, input },
        { reportFailure: false },
      );
  });
}
