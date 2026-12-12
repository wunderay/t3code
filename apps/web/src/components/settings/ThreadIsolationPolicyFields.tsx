import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ThreadIsolationBackendChoice,
  type ThreadIsolationNetwork,
  type ThreadIsolationOverride,
  type ThreadIsolationStatus,
} from "@t3tools/contracts";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { m, type MessageResolver } from "../../i18n/messages";
import { reconcileSnoozeDraft } from "./SnoozePresetsSettings.logic";
import { Button, InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export const NETWORK_CHOICES: ReadonlyArray<{
  readonly value: ThreadIsolationNetwork;
  readonly label: string;
}> = [
  { value: "provider", label: msg("Provider only") },
  { value: "listed", label: msg("Common hosts") },
  { value: "any", label: msg("Any host") },
];

export const NETWORK_DESCRIPTIONS = {
  provider: msg("Only the provider and T3 Code tools can be reached."),
  listed: msg("Allow the provider, GitHub, PyPI, npm and the hosts listed below."),
  any: msg(
    "Allow all hosts and ports except this machine, including the local network and cloud metadata.",
  ),
} satisfies Record<ThreadIsolationNetwork, string>;

export const BACKEND_CHOICES: ReadonlyArray<{
  readonly value: ThreadIsolationBackendChoice;
  readonly label: string;
}> = [
  { value: "automatic", label: msg("Auto") },
  { value: "srt", label: "srt" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
  { value: "docker", label: "Docker" },
];

export const FALLBACK_DESCRIPTION = {
  start: msg("If the sandbox is unavailable, the session starts without isolation."),
  refuse: msg("If the sandbox is unavailable, the session cannot start."),
};
export const unisolatedChoice = (refuse: boolean) => (refuse ? "refuse" : "start");

/**
 * The status line: the backend threads start under, or why none; and the providers that start
 * without isolation under it, grouped by reason.
 */
export function threadIsolationStatusText(
  status: ThreadIsolationStatus | undefined,
  resolve: MessageResolver = m,
): string | undefined {
  if (status === undefined) return undefined;
  const head =
    status.backend === "srt"
      ? status.bridge
        ? resolve(msg("In use: the Windows bridge prepared before srt."))
        : resolve(msg("In use: srt."))
      : status.backend === "docker"
        ? status.detail
          ? resolve(msg`In use: Docker, because ${{ detail: status.detail }}.`)
          : resolve(msg("In use: Docker."))
        : resolve(msg`Sandbox unavailable: ${{ detail: status.detail }}.`);
  const groups = new Map<string, Array<string>>();
  for (const [driver, reason] of Object.entries(
    status.backend === null ? {} : status[status.backend].notIsolated,
  )) {
    const name = PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? driver;
    groups.set(reason, [...(groups.get(reason) ?? []), name]);
  }
  const without = [...groups].map(([reason, names]) => `${names.join(", ")}: ${reason}`);
  // Threads that did start without isolation, counted by reason.
  const started = new Map<string, number>();
  for (const reason of Object.values(status.threads ?? {})) {
    started.set(reason, (started.get(reason) ?? 0) + 1);
  }
  const threads = [...started].map(([reason, count]) =>
    resolve(
      msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}: ${{ reason }}`,
    ),
  );
  return [
    head,
    ...(without.length === 0
      ? []
      : [resolve(msg`Without isolation: ${{ list: without.join("; ") }}.`)]),
    ...(threads.length === 0
      ? []
      : [resolve(msg`Started without isolation: ${{ list: threads.join("; ") }}.`)]),
  ].join(" ");
}

/** Why this thread's last session started without isolation, if it did. */
export const threadStartedUnisolated = (
  status: ThreadIsolationStatus | undefined,
  threadId: string,
): string | undefined => status?.threads?.[threadId];

/** Why a thread of this provider starts without isolation under this backend choice, if it does. */
export function threadNotIsolatedReason(
  status: ThreadIsolationStatus | undefined,
  choice: ThreadIsolationBackendChoice,
  driver: string | undefined,
): string | undefined {
  if (status === undefined) return undefined;
  const { srt, docker } = status;
  const backend =
    choice === "automatic"
      ? srt.unavailable === undefined
        ? "srt"
        : docker.unavailable === undefined
          ? "docker"
          : null
      : status[choice].unavailable === undefined
        ? choice
        : null;
  if (backend === null) {
    // In the server's words, so a thread's recorded reason and this one read the same.
    return choice === "automatic"
      ? // oxlint-disable-next-line t3code/no-untranslated-copy -- the server's own wording, so a recorded reason and this one read alike
        `neither srt nor Docker can be used here: ${srt.unavailable}, and ${docker.unavailable}`
      : `${choice === "srt" ? "srt" : "Docker"} cannot be used here: ${status[choice].unavailable}`;
  }
  return driver === undefined ? undefined : status[backend].notIsolated[driver];
}

export type ListKey =
  | "hosts"
  | "environment"
  | "writableFolders"
  | "readableFolders"
  | "keptFolders";

const isFolderField = (key: ListKey) =>
  key === "writableFolders" || key === "readableFolders" || key === "keptFolders";

/** Hosts and variable names, separated by spaces or commas, which neither may contain. */
const parseNames = (text: string): ReadonlyArray<string> =>
  text
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

/**
 * One list of the isolation policy, edited entry by entry so a folder may hold any character:
 * an entry is added with Enter, on leaving the field or with Browse… (folders), and removed
 * with its ×.
 */
export function ListEditor({
  listKey,
  entries,
  placeholder,
  disabled,
  label,
  wide,
  showAdd,
  onBrowse,
  onChange,
}: {
  readonly listKey: ListKey;
  readonly entries: ReadonlyArray<string>;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly label: string;
  readonly wide?: boolean;
  readonly showAdd?: boolean;
  /** Folders only: the OS-native picker, where the folder is on this machine. */
  readonly onBrowse?: (() => Promise<string | null>) | undefined;
  /**
   * Applies a change to the list as it is when the change lands, not as it was rendered: a
   * folder picked after an entry was added keeps that entry. undefined takes Settings' list.
   */
  readonly onChange: (
    update: (entries: ReadonlyArray<string> | undefined) => ReadonlyArray<string> | undefined,
    options?: { readonly onSaved?: () => void; readonly onFailed?: () => void },
  ) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [announced, setAnnounced] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const add = (added: ReadonlyArray<string>) => {
    // Said done once saved: a change that fails is not one that happened.
    setAnnounced(`Adding ${added.join(", ")}…`);
    onChange((current) => withEntries(current, undefined, added) ?? current, {
      onSaved: () =>
        setAnnounced(
          gt`Added ${{ entries: added.join(", ") }} to ${{ list: label.toLowerCase() }}.`,
        ),
      onFailed: () => setAnnounced(gt`Could not add ${{ entries: added.join(", ") }}.`),
    });
  };
  const remove = (entry: string) => {
    setAnnounced(`Removing ${entry}…`);
    onChange((current) => current?.filter((other) => other !== entry), {
      onSaved: () => setAnnounced(gt`Removed ${{ entry }} from ${{ list: label.toLowerCase() }}.`),
      onFailed: () => setAnnounced(gt`Could not remove ${{ entry }}.`),
    });
    // Its button is gone; the field that adds keeps the keyboard in the list.
    input.current?.focus();
  };
  const addDraft = () => {
    const added = typedEntries(draft, listKey);
    setDraft("");
    if (added.length > 0) add(added);
  };
  return (
    <div className={cn("flex flex-col gap-1.5", wide ? "w-full" : "w-full sm:w-72")}>
      {entries.length > 0 ? (
        <ul className="flex flex-wrap gap-1" aria-label={label}>
          {entries.map((entry) => (
            <li
              key={entry}
              className="inline-flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs"
            >
              <span className="min-w-0 break-all">{entry}</span>
              <InlineButton
                aria-label={gt`Remove ${{ entry }}`}
                disabled={disabled}
                onClick={() => remove(entry)}
              >
                <XIcon aria-hidden className="size-3" />
              </InlineButton>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex w-full items-center gap-2">
        <Input
          ref={input}
          size="sm"
          className="w-full"
          value={draft}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={gt`Add to ${{ list: label.toLowerCase() }}`}
          onValueChange={(next) => setDraft(next)}
          onBlur={addDraft}
          onKeyDown={(event) => {
            // Enter that confirms an IME composition is not an entry.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              addDraft();
            }
            // The first Escape drops what is typed; with nothing to drop it reaches the dialog.
            if (event.key === "Escape" && draft !== "") {
              event.stopPropagation();
              setDraft("");
            }
          }}
        />
        {showAdd ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !draft.trim()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={addDraft}
          >{gt`Add`}</Button>
        ) : null}
        {onBrowse === undefined ? null : (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-label={gt`Browse for ${{ list: label.toLowerCase() }}`}
            onClick={() => {
              onBrowse().then(
                (picked) => {
                  if (picked !== null) add([picked]);
                },
                (cause: unknown) =>
                  toastManager.add({
                    type: "error",
                    title: gt`Could not choose a folder`,
                    description: cause instanceof Error ? cause.message : String(cause),
                  }),
              );
            }}
          >
            {gt`Browse…`}
          </Button>
        )}
      </div>
      <p role="status" aria-live="polite" className="text-muted-foreground text-xs empty:hidden">
        {announced}
      </p>
    </div>
  );
}

/**
 * A list with entries added, or undefined when nothing changes. A thread taking the list in
 * Settings gets its own, starting from that one, so nothing it had is dropped.
 */
export function withEntries(
  entries: ReadonlyArray<string> | undefined,
  inherited: ReadonlyArray<string> | undefined,
  added: ReadonlyArray<string>,
): ReadonlyArray<string> | undefined {
  const current = entries ?? inherited ?? [];
  const fresh = added.filter(
    (entry, index) => !current.includes(entry) && added.indexOf(entry) === index,
  );
  return fresh.length > 0 || (entries === undefined && inherited !== undefined && added.length > 0)
    ? [...current, ...fresh]
    : undefined;
}

/** What is typed adds: a folder whole, whatever it holds; hosts and names split as listed. */
export const typedEntries = (text: string, key: ListKey): ReadonlyArray<string> =>
  isFolderField(key) ? (text.trim() === "" ? [] : [text.trim()]) : parseNames(text);

/**
 * A stored value edited in steps before the server confirms them, as the snooze options are:
 * each step applies to the draft the last one left; a value from the server that equals a write
 * in flight confirms it and those before it, and any other value replaces the draft; a failed
 * write shows the server's value again.
 */
export function pendingEdits<T>(initial: T) {
  let draft = initial;
  let seen = initial;
  let pending: ReadonlyArray<T> = [];
  return {
    current: () => draft,
    edit: (update: (value: T) => T) => {
      draft = update(draft);
      pending = [...pending, draft];
      return draft;
    },
    receive: (value: T) => {
      if (value === seen) return;
      seen = value;
      const reconciled = reconcileSnoozeDraft(pending, value);
      if (reconciled.adopt) {
        draft = value;
        pending = [];
      } else {
        pending = reconciled.pending;
      }
    },
    fail: () => {
      draft = seen;
      pending = [];
    },
  };
}

/** A stored value edited in steps; see pendingEdits. `save` reports back how the write went. */
export function useLatestEdit<T>(
  value: T,
  save: (
    next: T,
    previous: T,
    options: { readonly onFailed: () => void; readonly onSaved?: () => void },
  ) => void,
) {
  const [edits] = useState(() => pendingEdits(value));
  // What is shown is state: React Compiler caches a value read from `edits` during render.
  const [shown, setShown] = useState(value);
  const [received, setReceived] = useState(value);
  if (value !== received) {
    setReceived(value);
    edits.receive(value);
    setShown(edits.current());
  }
  const edit = (
    update: (current: T) => T,
    options?: {
      readonly onSaved?: (() => void) | undefined;
      readonly onFailed?: (() => void) | undefined;
    },
  ) => {
    const previous = edits.current();
    const next = edits.edit(update);
    setShown(next);
    save(next, previous, {
      onFailed: () => {
        edits.fail();
        setShown(edits.current());
        options?.onFailed?.();
      },
      ...(options?.onSaved ? { onSaved: options.onSaved } : {}),
    });
  };
  return { value: shown, edit };
}

export function IsolationChoices<T extends string>({
  choices,
  value,
  disabled,
  label,
  onChange,
}: {
  readonly choices: ReadonlyArray<{
    readonly value: T;
    readonly label: string;
    readonly disabled?: boolean;
  }>;
  readonly value: T;
  readonly disabled?: boolean;
  readonly label: string;
  readonly onChange: (value: T) => void;
}) {
  const messages = useMessages();
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      disabled={disabled}
      className="w-full flex-wrap"
      onValueChange={([next]) => {
        const choice = choices.find((item) => item.value === next);
        if (choice) onChange(choice.value);
      }}
    >
      {choices.map((choice) => (
        <Toggle disabled={choice.disabled} key={choice.value} value={choice.value} className="grow">
          {messages(choice.label)}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

/** The override with one field set, or cleared to take the global value. */
export function withOverride<K extends keyof ThreadIsolationOverride>(
  override: ThreadIsolationOverride,
  key: K,
  value: ThreadIsolationOverride[K] | undefined,
): ThreadIsolationOverride {
  const next: Record<string, unknown> = { ...override };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next as ThreadIsolationOverride;
}
