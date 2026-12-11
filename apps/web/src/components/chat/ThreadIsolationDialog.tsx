import { useAtomValue } from "@effect/atom-react";
import {
  isThreadIsolationRequired,
  type ScopedThreadRef,
  type ThreadIsolationOverride,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { useRef, useState } from "react";

import { useNativeFolderPicker } from "~/hooks/useNativeFolderPicker";
import { isRecentNewThread, rememberNewThreadIsolation } from "~/lib/newThreadPicks";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useServerConfigs, useThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";

import {
  BACKEND_CHOICES,
  ChoiceSelect,
  isFolderField,
  LIST_FIELDS,
  ListEditor,
  NETWORK_CHOICES,
  SANDBOX_CHOICES,
  threadNotIsolatedReason,
  threadStartedUnisolated,
  UNISOLATED_CHOICES,
  useLatestEdit,
  unisolatedChoice,
  withOverride,
} from "../settings/ThreadIsolationPolicyFields";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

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
    <ThreadIsolationDialog
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
      onClose={() => appAtomRegistry.set(threadIsolationDialogAtom, null)}
    />
  );
}

const NO_OVERRIDE: ThreadIsolationOverride = {};

function ThreadIsolationDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const policy = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.threadIsolationPolicy,
  );
  const storedOverride = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.threadIsolationOverrides[threadRef.threadId] ?? NO_OVERRIDE,
  );
  const updateSettings = useUpdateEnvironmentSettings(threadRef.environmentId);
  const writesInFlight = useRef(0);
  const [saving, setSaving] = useState(false);
  const { value: override, edit } = useLatestEdit(storedOverride, (next, _previous, options) => {
    writesInFlight.current += 1;
    setSaving(true);
    const finish = () => {
      writesInFlight.current -= 1;
      if (writesInFlight.current === 0) setSaving(false);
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
  const browseFolder = useNativeFolderPicker(threadRef.environmentId);
  const started = threadStartedUnisolated(config?.threadIsolation, threadRef.threadId);
  const missing = driver === undefined ? undefined : config?.threadIsolation?.partlyKnown?.[driver];
  const isolationRequired = isThreadIsolationRequired(config?.managedPolicy);
  const canOptOut = config?.threadIsolation?.supportsOptOut === true && !isolationRequired;
  const isolationDisabled = override.disabled === true && canOptOut;
  const notIsolated = isolationDisabled
    ? undefined
    : threadNotIsolatedReason(config?.threadIsolation, override.backend ?? policy.backend, driver);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && writesInFlight.current === 0) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Thread isolation for this thread</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              What this thread may reach and receive, in place of the choices in Settings. They
              apply from its next session; a thread cannot change them itself.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel aria-busy={saving}>
          {saving ? (
            <p role="status" className="mb-2 text-sm text-muted-foreground">
              <T>Saving sandbox settings…</T>
            </p>
          ) : null}
          {started === undefined ? null : (
            <p className="mb-2 text-sm text-warning-foreground">
              <T>
                This thread&apos;s last session started without isolation: <Var>{started}</Var>.
              </T>
            </p>
          )}
          {notIsolated === undefined || notIsolated === started ? null : (
            <p className="mb-4 text-sm text-warning-foreground">
              <T>
                With these choices it starts without isolation: <Var>{notIsolated}</Var>.
              </T>
            </p>
          )}
          <label className="mb-4 flex flex-col gap-1.5 text-sm">
            <span className="font-medium">
              <T>Sandbox</T>
            </span>
            <ChoiceSelect
              choices={canOptOut ? SANDBOX_CHOICES : BACKEND_CHOICES}
              value={isolationDisabled ? "none" : (override.backend ?? null)}
              inherited={policy.backend}
              disabled={false}
              wide
              label={gt`Sandbox for this thread`}
              onChange={(backend) =>
                edit((current) =>
                  backend === "none"
                    ? withOverride(current, "disabled", true)
                    : withOverride(
                        withOverride(current, "disabled", undefined),
                        "backend",
                        backend ?? undefined,
                      ),
                )
              }
            />
          </label>
          {isolationDisabled ? (
            <p className="mb-4 text-sm text-muted-foreground">
              <T>This thread will start without T3 Code sandboxing.</T>
            </p>
          ) : null}
          <label className="mb-4 flex flex-col gap-1.5 text-sm">
            <span className="font-medium">
              <T>If it cannot be sandboxed</T>
            </span>
            <ChoiceSelect
              choices={UNISOLATED_CHOICES}
              value={
                override.refuseUnisolated === undefined
                  ? null
                  : unisolatedChoice(override.refuseUnisolated)
              }
              inherited={unisolatedChoice(policy.refuseUnisolated)}
              disabled={isolationDisabled}
              wide
              label={gt`If this thread cannot be sandboxed`}
              onChange={(choice) =>
                edit((current) =>
                  withOverride(
                    current,
                    "refuseUnisolated",
                    choice === null ? undefined : choice === "refuse",
                  ),
                )
              }
            />
          </label>
          {config?.threadIsolation?.bridge ? (
            <p className="mb-4 text-muted-foreground text-sm">
              <T>
                The Windows bridge prepared before srt applies only the defaults below: any other
                choice stops Claude and Codex threads until it is reset here or in Settings.
              </T>
            </p>
          ) : null}
          <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium">
                <T>Network access</T>
              </span>
              <ChoiceSelect
                choices={NETWORK_CHOICES}
                value={override.network ?? null}
                inherited={policy.network}
                disabled={isolationDisabled}
                wide
                label={gt`Network access for this thread`}
                onChange={(network) =>
                  edit((current) => withOverride(current, "network", network ?? undefined))
                }
              />
            </label>
            {/* Kept folders are the machine's, set in Settings only. */}
            {LIST_FIELDS.filter((field) => field.key !== "keptFolders").map((field) => (
              <div key={field.key} className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium">{m(field.title)}</span>
                <ListEditor
                  listKey={field.key}
                  entries={override[field.key]}
                  inherited={policy[field.key]}
                  placeholder={field.placeholder}
                  disabled={isolationDisabled}
                  wide
                  label={gt`${{ field: m(field.title) }} for this thread`}
                  onBrowse={isFolderField(field.key) ? browseFolder : undefined}
                  onChange={(update, options) =>
                    edit(
                      (current) => withOverride(current, field.key, update(current[field.key])),
                      options,
                    )
                  }
                />
              </div>
            ))}
            {missing === undefined ? null : (
              <p className="text-muted-foreground text-xs">
                <T>
                  T3 Code&apos;s code does not name this agent&apos;s own <Var>{missing}</Var>: add
                  what it needs here or in Settings.
                </T>
              </p>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
