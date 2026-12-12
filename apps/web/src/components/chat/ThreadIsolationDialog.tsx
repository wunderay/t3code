import { useAtomValue } from "@effect/atom-react";
import {
  isThreadIsolationRequired,
  type ScopedThreadRef,
  type ThreadIsolationOverride,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useRef, useState } from "react";

import { IsolationControls } from "../settings/IsolationControls";
import { isRecentNewThread, rememberNewThreadIsolation } from "~/lib/newThreadPicks";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useServerConfigs, useThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";

import {
  threadNotIsolatedReason,
  threadStartedUnisolated,
  useLatestEdit,
} from "../settings/ThreadIsolationPolicyFields";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

/** Which thread has its isolation choices open; the thread menu closes as it opens them. */
const threadIsolationDialogAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-isolation:dialog-thread"),
);

export function openThreadIsolationDialog(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(threadIsolationDialogAtom, threadRef);
}

export function ThreadIsolationDialogHost() {
  const threadRef = useAtomValue(threadIsolationDialogAtom);
  if (threadRef === null) return null;
  return (
    <IsolationModal
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
    />
  );
}

function IsolationModal({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const writes = useRef(0);
  const close = () => {
    if (!writes.current) appAtomRegistry.set(threadIsolationDialogAtom, null);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogTitle className="sr-only">{gt`Thread isolation`}</DialogTitle>
        <DialogPanel>
          <ThreadIsolationEditor threadRef={threadRef} writesInFlightRef={writes} onClose={close} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const NO_OVERRIDE: ThreadIsolationOverride = {};

export function ThreadIsolationEditor({
  threadRef,
  writesInFlightRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly writesInFlightRef: React.RefObject<number>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const policy = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.threadIsolationPolicy,
  );
  const storedOverride = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.threadIsolationOverrides[threadRef.threadId] ?? NO_OVERRIDE,
  );
  const updateSettings = useUpdateEnvironmentSettings(threadRef.environmentId);
  const [saving, setSaving] = useState(false);
  const { value: override, edit } = useLatestEdit(storedOverride, (next, _previous, options) => {
    writesInFlightRef.current += 1;
    setSaving(true);
    const finish = () => {
      writesInFlightRef.current -= 1;
      if (writesInFlightRef.current === 0) setSaving(false);
    };
    updateSettings(
      {
        threadIsolationOverrides: {
          [threadRef.threadId]: Object.keys(next).length === 0 ? null : next,
        },
      },
      {
        onFailed: () => {
          finish();
          options.onFailed();
        },
        onSaved: () => {
          finish();
          options.onSaved?.();
          if (isRecentNewThread(threadRef.environmentId, threadRef.threadId)) {
            rememberNewThreadIsolation(threadRef.environmentId, next);
          }
        },
      },
    );
  });
  const config = useServerConfigs().get(threadRef.environmentId);
  const shell = useThreadShell(threadRef);
  const driver = useAtomValue(
    serverEnvironment.providersValueAtom(threadRef.environmentId),
    (providers) =>
      providers?.find((provider) => provider.instanceId === shell?.providerInstanceId)?.driver,
  );
  const started = threadStartedUnisolated(config?.threadIsolation, threadRef.threadId);
  const missing = driver === undefined ? undefined : config?.threadIsolation?.partlyKnown?.[driver];
  const isolationRequired = isThreadIsolationRequired(config?.managedPolicy);
  const canOptOut = config?.threadIsolation?.supportsOptOut === true && !isolationRequired;
  const isolationDisabled = override.disabled === true && canOptOut;
  const notIsolated = isolationDisabled
    ? undefined
    : threadNotIsolatedReason(config?.threadIsolation, override.backend ?? policy.backend, driver);

  return (
    <div className="space-y-3 text-sm" aria-busy={saving}>
      <IsolationControls
        environmentId={threadRef.environmentId}
        policy={policy}
        value={override}
        edit={edit}
        enabled={!isolationDisabled}
        canOptOut={canOptOut}
        notice={
          <>
            <p className="text-xs text-muted-foreground">{gt`Changes apply to the next session. Unchanged options follow Settings.`}</p>
            {started === undefined ? null : (
              <p className="mb-2 text-sm text-warning-foreground">
                <T>
                  This thread&apos;s last session started without isolation: <Var>{started}</Var>.
                </T>
              </p>
            )}
            {notIsolated === undefined ? null : (
              <p className="mb-4 text-sm text-warning-foreground">
                <T>
                  Sandbox unavailable: <Var>{notIsolated}</Var>.
                </T>
              </p>
            )}
            {config?.threadIsolation?.bridge ? (
              <p className="mb-4 text-muted-foreground text-sm">
                <T>
                  The Windows bridge prepared before srt applies only the defaults below: any other
                  choice stops Claude and Codex threads until it is reset here or in Settings.
                </T>
              </p>
            ) : null}

            {missing === undefined ? null : (
              <p className="text-muted-foreground text-xs">
                <T>
                  T3 Code&apos;s code does not name this agent&apos;s own <Var>{missing}</Var>: add
                  what it needs here or in Settings.
                </T>
              </p>
            )}
          </>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {saving ? (
          <span role="status" className="text-xs text-muted-foreground">
            <T>Saving sandbox settings…</T>
          </span>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={Object.keys(override).length === 0}
            onClick={() => edit(() => NO_OVERRIDE)}
          >{gt`Use settings defaults`}</Button>
        )}
        <Button size="sm" disabled={saving} onClick={onClose}>{gt`Done`}</Button>
      </div>
    </div>
  );
}
