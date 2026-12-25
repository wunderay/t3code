import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createServerUpdateScreenAtoms,
  type ServerUpdateScreen,
  serverUpdateScreenText,
  stillOnVersionText,
  type UpdateScreenText,
  updateVersionsText,
} from "@t3tools/client-runtime/state/updateScreen";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { DatabaseMigrationProgress } from "@t3tools/contracts/server";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { environmentCatalog } from "../connection/catalog";
import { useDesktopUpdateState } from "../state/desktopUpdate";
import { primaryServerSettingsAtom, serverEnvironment } from "../state/server";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { Button } from "./ui/button";

const LOGO_SRC = "/apple-touch-icon.png";
// Fetched with this chunk, while whatever serves it is still up.
new Image().src = LOGO_SRC;

const SLOW_INSTALL_MS = 2 * 60_000;

const { screenAtom, hiddenRunIdAtom, detailAtom } = createServerUpdateScreenAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  retryNow: (registry, environmentId) => environmentCatalog.retryNow.run(registry, environmentId),
});

interface UpdateScreenViewProps extends UpdateScreenText {
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
}

function UpdateDialog({ title, versions, step, lines, action }: UpdateScreenViewProps) {
  const titleId = useId();
  const textId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only showModal puts it above toasts and other dialogs and keeps focus inside.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Not its button: a key meant for the composer must not press that.
    dialog?.focus();
    // Closing, unlike removal, gives focus back to where the person was typing.
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={textId}
      tabIndex={-1}
      className="fixed inset-0 m-0 size-full max-h-none max-w-none scrollbar-gutter-both overflow-y-auto border-0 bg-background p-6 text-foreground outline-none"
      onCancel={(event) => {
        event.preventDefault();
        action?.run();
      }}
      // Browsers close a dialog on a second Escape without asking.
      onClose={(event) => {
        if (event.currentTarget.isConnected && !event.currentTarget.open) {
          event.currentTarget.showModal();
        }
      }}
    >
      <div className="mx-auto flex min-h-full max-w-xs flex-col items-center justify-center text-center">
        <img src={LOGO_SRC} alt="" className="size-16 object-contain" />
        <h1 id={titleId} className="mt-6 text-lg font-medium">
          {title}
        </h1>
        {versions === undefined ? null : (
          <p className="mt-1 text-sm text-muted-foreground tabular-nums">{versions}</p>
        )}
        {step ? (
          <>
            <div className="mt-4 h-1 w-full overflow-hidden rounded-full bg-skeleton" aria-hidden>
              <div className="h-full bg-foreground" style={{ width: `${step.done * 100}%` }} />
            </div>
            <p role="status" className="mt-2 text-sm text-muted-foreground tabular-nums">
              {step.label}
            </p>
          </>
        ) : null}
        <div id={textId} role="status" className="mt-4 space-y-2 text-sm text-muted-foreground">
          {lines.map((line) => (
            <p key={line} className="wrap-anywhere text-pretty">
              {line}
            </p>
          ))}
        </div>
        {action === undefined ? null : (
          <div className="mt-6">
            <Button onClick={action.run}>{action.label}</Button>
          </div>
        )}
      </div>
    </dialog>
  );
}

/** Covers every window of the app, as a popped-out thread cannot be used either. */
function UpdateScreenView(props: UpdateScreenViewProps) {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  return [window, ...popouts.map((popout) => popout.window)].map((view, index) =>
    createPortal(
      <UpdateDialog {...props} />,
      view.document.body,
      popouts[index - 1]?.key ?? "main",
    ),
  );
}

function useAfter(delayMs: number): boolean {
  const [after, setAfter] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows a timer.
  useLayoutEffect(() => {
    const timer = window.setTimeout(() => setAfter(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);
  return after;
}

function DesktopInstalling({
  state,
  continues,
  onHide,
}: {
  readonly state: DesktopUpdateState & { readonly installing: string };
  readonly continues: boolean;
  readonly onHide: () => void;
}) {
  const gt = useGT();
  const slow = useAfter(SLOW_INSTALL_MS);
  return (
    <UpdateScreenView
      title={gt`T3 Code is updating`}
      versions={updateVersionsText(state.currentVersion, state.installing)}
      lines={[
        gt`T3 Code closes and opens again by itself.`,
        ...(continues ? [gt`Agents continue afterwards.`] : []),
        ...(slow
          ? [
              gt`This is taking longer than usual. If nothing happens, quit T3 Code and open it again.`,
            ]
          : []),
      ]}
      action={slow ? { label: gt`Hide`, run: onHide } : undefined}
    />
  );
}

/** Follows this app's own install; it ends with the app quitting, or here when that fails. */
function useDesktopInstall(state: DesktopUpdateState | null) {
  const [install, setInstall] = useState<"none" | "running" | "hidden" | "failed">("none");
  const installing = state?.installing;
  if (installing !== undefined && (install === "none" || install === "failed")) {
    setInstall("running");
  } else if (installing === undefined && (install === "running" || install === "hidden")) {
    setInstall(install === "running" && state?.errorContext === "install" ? "failed" : "none");
  }
  return [install, setInstall] as const;
}

/** This app's own install outranks what its server says about itself. */
export function UpdateScreenContent({
  desktop,
  desktopContinues,
  server,
  serverContinues,
  step,
  onHideServer,
}: {
  readonly desktop: DesktopUpdateState | null;
  readonly desktopContinues: boolean;
  readonly server: ServerUpdateScreen | null;
  readonly serverContinues: boolean;
  readonly step: DatabaseMigrationProgress | null;
  readonly onHideServer: (runId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [install, setInstall] = useDesktopInstall(desktop);

  const hideServer = () => {
    if (server !== null) onHideServer(server.runId);
  };
  // The server restarted with the app and would only repeat it.
  const endInstall = (next: "hidden" | "none") => {
    setInstall(next);
    hideServer();
  };
  if (install === "running" && desktop?.installing !== undefined) {
    return (
      <DesktopInstalling
        state={{ ...desktop, installing: desktop.installing }}
        continues={desktopContinues}
        onHide={() => endInstall("hidden")}
      />
    );
  }
  if (install === "failed") {
    return (
      <UpdateScreenView
        title={gt`The update did not finish`}
        lines={[m(stillOnVersionText("T3 Code", desktop?.currentVersion ?? ""))]}
        action={{ label: gt`Back to T3 Code`, run: () => endInstall("none") }}
      />
    );
  }
  if (server === null) return null;
  const { action, ...text } = serverUpdateScreenText(
    server,
    { step, continues: serverContinues },
    m,
  );
  return (
    // A new dialog, so that a screen reader says how the update ended.
    <UpdateScreenView key={server.kind} {...text} action={{ label: action, run: hideServer }} />
  );
}

export default function UpdateScreen(): ReactNode {
  const { step, continues } = useAtomValue(detailAtom);
  return (
    <UpdateScreenContent
      desktop={useDesktopUpdateState()}
      desktopContinues={useAtomValue(primaryServerSettingsAtom).continueThreadsAfterServerUpdate}
      server={useAtomValue(screenAtom)}
      serverContinues={continues}
      step={step}
      onHideServer={useAtomSet(hiddenRunIdAtom)}
    />
  );
}
