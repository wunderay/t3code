import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";

import { assetEnvironment, readSavedAssetUrl } from "~/state/assets";
import { useCanOpenHostFiles } from "~/state/filesystem";
import { readPreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

/**
 * Mints a URL that serves a host file's bytes, or this device's copy while the host is away; null
 * when this connection cannot read files.
 */
export function useFileUrl(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const canOpenFiles = useCanOpenHostFiles(environmentId);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  if (!canOpenFiles || environmentId === null) return null;
  return async (cwd: string, path: string) => {
    const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
    const resource = {
      _tag: "draft-workspace-file",
      cwd,
      path,
      disposition: "attachment",
    } as const;
    if (!httpBaseUrl) {
      const saved = await readSavedAssetUrl(environmentId, resource);
      if (saved === null) throw new Error(gt`Reconnect to the environment and try again.`);
      return saved;
    }
    const result = await createUrl({ environmentId, input: { resource } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    if (!url) throw new Error(gt`The file could not be loaded. Try again.`);
    return url;
  };
}
