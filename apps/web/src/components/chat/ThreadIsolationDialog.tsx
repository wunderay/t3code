import { useAtomValue } from "@effect/atom-react";
import { threadIsolationWrite } from "@t3tools/client-runtime/threadIsolation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isThreadIsolationRequired } from "@t3tools/contracts/managedPolicy";
import type { ThreadIsolationOverride } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import { useRef, useState } from "react";

import { IsolationControls } from "../settings/IsolationControls";
import { isRecentNewThread, rememberNewThreadIsolation } from "~/lib/newThreadPicks";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useThreadIsolationOverride } from "~/hooks/useThreadIsolationOverride";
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
  const panel = useRef<HTMLDivElement>(null);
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
      <DialogPopup
        onScrollCapture={({ target }) => {
          if (!(target instanceof HTMLElement) || !panel.current || !target.contains(panel.current))
            return;
          // Keep the visible area when a collapse would clamp scrollTop and move the clicked control.
          panel.current.style.minHeight =
            target.scrollTop > 0 ? `${target.scrollTop + target.clientHeight}px` : "";
        }}
        bottomStickOnMobile={false}
        showCloseButton={false}
        className="row-start-1 row-end-4 mt-[6dvh] max-h-[calc(100%-6dvh)] max-w-md self-start"
      >
        <DialogTitle className="sr-only">{gt`Thread isolation`}</DialogTitle>
        <DialogPanel ref={panel}>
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
  const shell = useThreadShell(threadRef);
  const storedOverride = useThreadIsolationOverride(threadRef) ?? NO_OVERRIDE;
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
          [threadRef.threadId]: threadIsolationWrite(next, shell?.lineage.parentThreadId),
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
    <div
      className="flex shrink-0 flex-col gap-3 text-sm group-data-[side=top]/sandbox:flex-col-reverse"
      aria-busy={saving}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="grid min-w-0 items-center justify-items-start [&>*]:col-start-1 [&>*]:row-start-1">
          <span
            role="status"
            className="text-xs text-muted-foreground"
            style={{ visibility: saving ? "visible" : "hidden" }}
          >
            <T>Saving sandbox settings…</T>
          </span>
          <Button
            className="max-w-full whitespace-normal"
            style={{ visibility: saving ? "hidden" : "visible" }}
            size="xs"
            variant="ghost"
            disabled={Object.keys(override).length === 0}
            onClick={() => edit(() => NO_OVERRIDE)}
          >{gt`Use settings defaults`}</Button>
        </div>
        <Button size="sm" disabled={saving} onClick={onClose}>{gt`Done`}</Button>
      </div>
      <IsolationControls
        environmentId={threadRef.environmentId}
        policy={policy}
        value={override}
        edit={edit}
        enabled={!isolationDisabled}
        canOptOut={canOptOut}
        runtimeStatus={
          notIsolated === undefined ? null : (
            <p className="text-sm text-warning-foreground" role="status">
              <T>
                Sandbox unavailable: <Var>{notIsolated}</Var>.
              </T>
            </p>
          )
        }
        notice={
          <>
            <p className="text-xs text-muted-foreground">{gt`Network access and hosts apply right away, and so do added folders on Windows. Other changes apply at this thread's next message. Unchanged options follow Settings.`}</p>
            {started === undefined ? null : (
              <p className="mb-2 text-sm text-warning-foreground">
                <T>
                  This thread&apos;s last session started without isolation: <Var>{started}</Var>.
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
    </div>
  );
}
