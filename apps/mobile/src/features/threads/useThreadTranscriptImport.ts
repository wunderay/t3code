import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";

import { threadTranscriptImportEnvironments } from "../../lib/threadTranscriptAttachment";
import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";

export interface ThreadTranscriptImport {
  readonly onOpen: () => void;
}

/**
 * Offers a thread from an environment the agent cannot read as a transcript attachment, like
 * dropping one on web's composer. The picker lists the threads once it opens.
 */
export function useThreadTranscriptImport(input: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string | null;
  readonly serverConfig: ServerConfig | null;
}): ThreadTranscriptImport | null {
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const linked = useLinkedEnvironments(input.environmentId);
  const draftKey = input.draftKey;
  const takesFiles =
    input.serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes !== undefined;
  if (draftKey === null || !takesFiles) return null;
  const sources = threadTranscriptImportEnvironments(
    environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
    { environmentId: input.environmentId, linked: new Set(linked.keys()) },
  );
  if (sources.length === 0) return null;
  return {
    onOpen: () =>
      navigation.navigate("ThreadTranscriptImport", {
        environmentId: input.environmentId,
        draftKey,
      }),
  };
}
