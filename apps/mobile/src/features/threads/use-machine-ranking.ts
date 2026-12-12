import { useAtomValue } from "@effect/atom-react";
import { chooseLoadBalancedEnvironment } from "@t3tools/client-runtime/load-balancing";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent, useRef } from "react";
import { buildModelOptions } from "../../lib/modelOptions";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useServerConfigs } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import {
  getComposerDraftSnapshot,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import { useNewTaskFlow } from "./new-task-flow-provider";
import { matchingLoadTargets, canRouteBlankDraft } from "./new-task-project-selection";

export function useMachineRanking(manual = false) {
  const flow = useNewTaskFlow();
  const configs = useServerConfigs();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const balancing = AsyncResult.isSuccess(preferences)
    ? preferences.value.loadBalancing
    : undefined;
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const query = useAtomQueryRunner(serverEnvironment.hostResources, {
    refresh: true,
    reportFailure: false,
  });
  const selected = flow.selectedProject;
  const eligible =
    (manual ||
      (balancing?.enabled &&
        !flow.prompt &&
        !flow.attachments.length &&
        !flow.hasManualEnvironment())) &&
    selected?.repositoryIdentity &&
    flow.selectedModelKey &&
    flow.environments.length > 1
      ? matchingLoadTargets(
          flow.projectScopes,
          selected,
          balancing?.enabled ? balancing.weights : {},
          (project) => {
            const id = project.environmentId;
            const config = configs.get(id);
            return (
              !!config &&
              connectedEnvironments.some(
                (e) => e.environmentId === id && e.connectionState === "connected",
              ) &&
              readEnvironmentScope(id, AuthOrchestrationOperateScope) &&
              readEnvironmentScope(id, AuthOrchestrationReadScope) &&
              buildModelOptions(config, null, undefined, project.id).some(
                (option) =>
                  option.key === flow.selectedModelKey &&
                  option.providerDriver === flow.selectedModelOption?.providerDriver &&
                  !option.isUnavailable,
              )
            );
          },
        )
      : [];
  async function rank(signal?: AbortSignal) {
    const samples = await Promise.all(
      eligible.map(async ({ project, weight }) => {
        const environmentId = project.environmentId;
        const result = await query({ environmentId, input: {} }, signal ? { signal } : undefined);
        return {
          environmentId,
          weight,
          resources: result._tag === "Success" ? result.value : null,
          receivedAt: Date.now(),
        };
      }),
    );
    return chooseLoadBalancedEnvironment(samples, Date.now());
  }
  return { eligible, rank };
}

export function useBalanceBlankDraft(allowed: boolean) {
  const flow = useNewTaskFlow();
  const { eligible, rank } = useMachineRanking();
  const { draftKey, selectedProjectKey, selectedModelKey } = flow;
  const finished = useRef<string | null>(null);
  const scope =
    allowed &&
    draftKey &&
    selectedProjectKey &&
    selectedModelKey &&
    !flow.submitting &&
    !flow.switchingToEnvironmentId &&
    !flow.prompt &&
    !flow.attachments.length &&
    !flow.isScratchDraft &&
    !flow.selectedWorktreePath &&
    !flow.pullRequestReference &&
    eligible.some((row) => row.project.environmentId !== flow.selectedEnvironmentId)
      ? JSON.stringify([
          draftKey,
          selectedProjectKey,
          selectedModelKey,
          eligible.map(({ project, weight }) => [project.environmentId, project.id, weight]),
        ])
      : null;
  const apply = useEffectEvent((target: string | null, requested: string) => {
    if (
      !draftKey ||
      !flow.selectedModel ||
      flow.hasManualEnvironment() ||
      scope !== requested ||
      flow.getSelectedProjectKey() !== selectedProjectKey
    )
      return;
    const project = eligible.find((row) => row.project.environmentId === target)?.project;
    if (
      !project ||
      target === flow.selectedEnvironmentId ||
      !readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    if (!canRouteBlankDraft(getComposerDraftSnapshot(draftKey), flow.selectedProject)) return;
    updateComposerDraftSettings(draftKey, { modelSelection: flow.selectedModel });
    flow.setProject(project);
  });
  const sample = useEffectEvent((signal: AbortSignal) => rank(signal));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route a fresh draft once, before a user attaches content or picks another machine
  useEffect(() => {
    if (!draftKey || !scope || finished.current === draftKey) return;
    const controller = new AbortController();
    void sample(controller.signal).then((target) => {
      if (controller.signal.aborted) return;
      finished.current = draftKey;
      apply(target, scope);
    });
    return () => controller.abort();
  }, [draftKey, scope]);
}
