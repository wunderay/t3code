import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { clampFileAttachmentUploadBytes } from "@t3tools/client-runtime/state/attachments";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import { EnvironmentRequestInvalidError } from "@t3tools/contracts/environmentHttp";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { EmptyState } from "../../components/ui/EmptyState";
import { SelectionRow } from "../../components/ui/SelectionRow";
import {
  createGeneratedComposerAttachment,
  removePersistedComposerAttachmentFile,
} from "../../lib/composerImages";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  threadTranscriptAttachment,
  threadTranscriptImportCandidates,
  threadTranscriptImportEnvironments,
} from "../../lib/threadTranscriptAttachment";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";
import { useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useThreadSearch } from "../../state/queries";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  appendComposerDraftAttachments,
  captureComposerDraftInsertion,
} from "../../state/use-composer-drafts";
import { PullRequestSearchSheet } from "../pull-requests/PullRequestSearchSheet";

const isEnvironmentRequestInvalidError = Schema.is(EnvironmentRequestInvalidError);

type TranscriptImportTarget = {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
};

/** Search over threads on environments the agent cannot read, to attach one as a transcript. */
export function ThreadTranscriptImportScreen({ route }: StaticScreenProps<TranscriptImportTarget>) {
  const { environmentId, draftKey } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const maxBytes = serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes;
  const shells = useVisibleThreadShells();
  const { environments } = useEnvironments();
  const linked = useLinkedEnvironments(environmentId);
  const loadTranscript = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
  });
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState<ThreadId | null>(null);
  const connectedLabels = new Map(
    environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => [environment.environmentId, environment.label]),
  );
  const sources = threadTranscriptImportEnvironments([...connectedLabels.keys()], {
    environmentId,
    linked: new Set(linked.keys()),
  });
  const labels = new Map(sources.map((source) => [source, connectedLabels.get(source) ?? ""]));
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(sources, query, { titlesOnly: true });
  const candidates = threadTranscriptImportCandidates(shells, labels, query);
  type Candidate = (typeof candidates)[number];

  const fail = (message: string) => Dialog.alert(gt`Could not import the thread`, message);
  /** True once the transcript is in the draft. */
  const attachTranscript = async (thread: Candidate, signal: AbortSignal) => {
    if (maxBytes === undefined) {
      fail(gt`This environment does not accept file attachments.`);
      return false;
    }
    const result = await loadTranscript({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      fail(
        isEnvironmentRequestInvalidError(error) && error.reason === "thread_transcript_too_large"
          ? gt`This thread exceeds the attachment size limit. Try a shorter thread.`
          : (errorDisplayMessage(error, m) ?? gt`Try again.`),
      );
      return false;
    }
    const file = threadTranscriptAttachment(thread.environmentId, result.value);
    const attachment = await createGeneratedComposerAttachment({
      contents: file.text,
      name: file.name,
      mimeType: file.mimeType,
      maxBytes: clampFileAttachmentUploadBytes(maxBytes),
    });
    const rejected = signal.aborted
      ? 1
      : appendComposerDraftAttachments(draftKey, [attachment], {
          appendReference: true,
          skipImageReferencesWithoutText: true,
          insertion: captureComposerDraftInsertion(draftKey),
        });
    if (rejected === 0) return true;
    await removePersistedComposerAttachmentFile(attachment.fileUri);
    if (!signal.aborted) {
      fail(
        gt`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
      );
    }
    return false;
  };
  // A load may finish after the draft was discarded or the composer moved off it.
  const importThread = (thread: Candidate) => {
    if (importing !== null) return;
    setImporting(thread.id);
    const operation = startComposerDraftOperation(draftKey);
    void attachTranscript(thread, operation.signal)
      .then((attached) => {
        if (attached) navigation.goBack();
      })
      .catch((error: unknown) => fail(errorDisplayMessage(error, m) ?? gt`Try again.`))
      .finally(() => {
        operation.finish();
        setImporting(null);
      });
  };

  return (
    <PullRequestSearchSheet
      title={gt`Thread from another environment`}
      placeholder={gt`Search threads or environments`}
      closeAccessibilityLabel={gt`Close thread picker`}
      clearAccessibilityLabel={gt`Clear search`}
      query={query}
      onQueryChange={setQuery}
    >
      {({ paddingBottom }) => (
        <LegendList
          renderScrollComponent={NativeScrollView}
          data={candidates}
          keyExtractor={(thread) => scopedThreadKey(thread.environmentId, thread.id)}
          extraData={importing}
          estimatedItemSize={64}
          recycleItems
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom }}
          renderItem={({ item, index }) => {
            const label = labels.get(item.environmentId);
            return (
              <SelectionRow
                title={item.title || gt`Untitled thread`}
                {...(label ? { subtitle: label } : {})}
                selected={false}
                disabled={importing !== null}
                leading={importing === item.id ? <AppActivityIndicator size="small" /> : undefined}
                isFirst={index === 0}
                isLast={index === candidates.length - 1}
                onPress={() => importThread(item)}
              />
            );
          }}
          ListEmptyComponent={
            <EmptyState
              title={query.trim().length > 0 ? gt`No matching threads` : gt`No threads to import`}
              detail={
                query.trim().length > 0
                  ? gt`Try another title or environment.`
                  : gt`Only unarchived threads on other connected environments can be imported.`
              }
              variant="plain"
            />
          }
        />
      )}
    </PullRequestSearchSheet>
  );
}
