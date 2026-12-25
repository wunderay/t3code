import { RegistryContext } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useCallback, useContext } from "react";

import { subscribeAppActive } from "../../lib/appState";
import { vcsEnvironment } from "../../state/vcs";

export function useRefreshBranchesOnFocus(
  environmentId: EnvironmentId | undefined,
  cwd: string | null | undefined,
) {
  const registry = useContext(RegistryContext);
  useFocusEffect(
    useCallback(() => {
      if (environmentId === undefined || !cwd) return;
      const target = { environmentId, input: { cwd } };
      // HEAD alone does not change when a branch is created in another client.
      void runAtomCommand(registry, vcsEnvironment.refreshLocalStatusForPicker, target, {
        reportFailure: false,
      });
      return subscribeAppActive(() => {
        void runAtomCommand(registry, vcsEnvironment.refreshBranch, target, {
          reportFailure: false,
        });
      });
    }, [cwd, environmentId, registry]),
  );
}
