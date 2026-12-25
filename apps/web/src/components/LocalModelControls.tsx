import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalModel } from "@t3tools/contracts/providerSetup";
import { useGT, useMessages } from "gt-react";
import { PowerIcon, ServerOffIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import {
  ComposerControl,
  ComposerControlIcon,
  type ComposerControlSize,
} from "./chat/ComposerControl";
import { SettingsRow } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { toastManager } from "./ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const NO_MODELS: ReadonlyArray<LocalModel> = [];

const runtimeOf = (model: LocalModel) => model.runtime ?? "Ollama";

/** Local models T3 Code started for an instance and that are still live. */
export function useLiveLocalModels(
  environmentId: EnvironmentId | null,
  instanceId: ProviderInstanceId,
): ReadonlyArray<LocalModel> {
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.localModels({ environmentId, input: {} }),
  );
  const models = query.data?.models ?? NO_MODELS;
  return models.filter((model) => model.instanceId === instanceId);
}

function useStopLocalModel(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const canStop = useAtomValue(serverEnvironment.stopLocalModel.permissionAtom(environmentId));
  const stopModel = useAtomCommand(serverEnvironment.stopLocalModel, {
    label: "local model stop",
    reportFailure: false,
  });
  const [stopping, setStopping] = useState<string | null>(null);
  const stop = async (model: LocalModel, stopServer = false) => {
    if (stopping !== null) return;
    setStopping(model.model);
    const result = await stopModel({
      environmentId,
      input: {
        instanceId: model.instanceId,
        model: model.model,
        ...(stopServer ? { stopServer } : {}),
      },
    });
    setStopping(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: stopServer
          ? gt`Could not stop ${{ runtime: runtimeOf(model) }}`
          : gt`Could not stop ${{ model: model.runtimeModel }}`,
        description: thrownErrorMessage(error, m) ?? String(error),
      });
    }
  };
  return { canStop, stopping, stop };
}

/** Beside the composer's model picker while the thread's local model is live. */
export function ComposerLocalModelControl(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly size: ComposerControlSize;
}) {
  const gt = useGT();
  const live = useLiveLocalModels(props.environmentId, props.instanceId).find(
    (candidate) => candidate.model === props.model,
  );
  const { canStop, stopping, stop } = useStopLocalModel(props.environmentId);
  if (live === undefined || !canStop) return null;
  const runtime = runtimeOf(live);
  const label = gt`Stop and unload ${{ model: live.runtimeModel }}`;
  const stopServerHint = gt`Stop the ${{ runtime }} server T3 Code started. This also ends any other app's use of it.`;
  return (
    <>
      {live.loaded ? (
        <Tooltip>
          <TooltipTrigger
            delay={200}
            render={
              <ComposerControl
                size={props.size}
                aria-label={label}
                data-local-model-stop=""
                disabled={stopping !== null}
                onClick={() => void stop(live)}
              />
            }
          >
            <ComposerControlIcon icon={PowerIcon} size={props.size} />
          </TooltipTrigger>
          <TooltipPopup side="top">
            {gt`${{ model: live.runtimeModel }} is loaded in ${{ runtime }}. Unload it.`}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {live.serverStartedByT3 ? (
        <Tooltip>
          <TooltipTrigger
            delay={200}
            render={
              <ComposerControl
                size={props.size}
                aria-label={gt`Stop ${{ runtime }}`}
                data-local-model-stop-server=""
                disabled={stopping !== null}
                onClick={() => void stop(live, true)}
              />
            }
          >
            <ComposerControlIcon icon={ServerOffIcon} size={props.size} />
          </TooltipTrigger>
          <TooltipPopup side="top">{stopServerHint}</TooltipPopup>
        </Tooltip>
      ) : null}
    </>
  );
}

/** Rows on the provider's settings card, one per live local model. */
export function LocalModelSettingsRows(props: {
  readonly environmentId: EnvironmentId;
  readonly models: ReadonlyArray<LocalModel>;
}) {
  const gt = useGT();
  const { canStop, stopping, stop } = useStopLocalModel(props.environmentId);
  return props.models.map((model) => (
    <SettingsRow
      key={model.model}
      data-local-model-row=""
      title={gt`Local model: ${{ model: model.runtimeModel }}`}
      description={[
        model.loaded ? gt`Loaded in ${{ runtime: runtimeOf(model) }}` : gt`Not loaded`,
        model.serverStartedByT3 ? gt`${{ runtime: runtimeOf(model) }} started by T3 Code` : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      control={
        canStop ? (
          <div className="flex gap-2">
            {model.loaded ? (
              <Button
                size="sm"
                variant="outline"
                disabled={stopping !== null}
                onClick={() => void stop(model)}
              >
                {gt`Unload`}
              </Button>
            ) : null}
            {model.serverStartedByT3 ? (
              <Button
                size="sm"
                variant="outline"
                title={gt`Stop the ${{ runtime: runtimeOf(model) }} server T3 Code started. This also ends any other app's use of it.`}
                disabled={stopping !== null}
                onClick={() => void stop(model, true)}
              >
                {gt`Stop ${{ runtime: runtimeOf(model) }}`}
              </Button>
            ) : null}
          </div>
        ) : null
      }
    />
  ));
}
