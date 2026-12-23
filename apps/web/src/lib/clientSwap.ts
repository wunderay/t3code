import { CLIENT_SWAP_EVENT } from "@t3tools/shared/clientSwap";

const STORAGE_KEY = "t3code:client-swap-view";
const TYPING_PAUSE_MS = 3000;
const TEXT_INPUT_TYPES = new Set(["text", "url", "email", "password", "number", "tel"]);

const encode = (_key: string, value: unknown) =>
  value instanceof Map ? { $map: [...value] } : value instanceof Set ? { $set: [...value] } : value;

function decode(_key: string, value: unknown) {
  if (typeof value !== "object" || value === null) return value;
  if ("$map" in value) return new Map(value.$map as [unknown, unknown][]);
  return "$set" in value ? new Set(value.$set as unknown[]) : value;
}

/** Whether keys now go somewhere else than to a message for an agent. */
function isTypingElsewhere(): boolean {
  const focused = document.activeElement;
  return (
    focused !== null &&
    focused.matches(
      'input, textarea, select, [contenteditable="true"], [role="textbox"], iframe, webview',
    ) &&
    focused.closest('[data-workspace-area="composer"]') === null
  );
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

function typedField(event: Event): TextField | undefined {
  const field = event.composedPath()[0];
  if (field instanceof HTMLTextAreaElement) return field;
  return field instanceof HTMLInputElement &&
    TEXT_INPUT_TYPES.has(field.type) &&
    !["combobox", "searchbox"].includes(field.role ?? "")
    ? field
    : undefined;
}

/**
 * The desktop app, and a browser tab by itself (servedClient.ts), can load a changed build of this
 * client while agents work. First comes `CLIENT_SWAP_EVENT`; cancelling it asks for a later try,
 * and letting it pass means the page reloads now. Modules register here what a reload would lose, so none of them has to be loaded for it.
 */
export function createClientSwap() {
  const holds: (() => boolean)[] = [];
  const views = new Map<string, () => unknown>();
  let saved: Record<string, unknown> | undefined;
  let awaitsFocus = false;

  function readSaved(): Record<string, unknown> {
    if (saved) return saved;
    try {
      saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}", decode) as Record<
        string,
        unknown
      >;
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Without storage, or with an unreadable value, the page opens as after any reload.
      saved = {};
    }
    return saved;
  }

  /** Puts the reload off while `isBusy` returns true. */
  function holdClientSwapWhile(isBusy: () => boolean): void {
    holds.push(isBusy);
  }

  /** Carries view state that lives in memory over to the page that replaces this one. */
  function keepAcrossClientSwap<T>(name: string, read: () => T, restore: (value: T) => void): void {
    views.set(name, read);
    const { [name]: value } = readSaved();
    delete readSaved()[name];
    if (value !== undefined) restore(value as T);
  }

  /** `keepAcrossClientSwap` for a module's own map. */
  function keepMapAcrossClientSwap<K, V>(name: string, map: Map<K, V>): void {
    keepAcrossClientSwap(
      name,
      () => map,
      (value) => {
        for (const [key, entry] of value) map.set(key, entry);
      },
    );
  }

  function startClientSwap(): () => void {
    const life = new AbortController();
    // Text typed outside the composer lives in component state. It counts while its field is shown.
    // A dialog can put a field away and keep its text, as between two steps, so it counts itself.
    // Settings are a dialog too, but keep nothing back.
    const typed = new Set<Element>();
    let typedAt = Number.NEGATIVE_INFINITY;
    const holdsText = () => {
      for (const field of typed)
        if (!field.isConnected || ("value" in field && field.value === "")) typed.delete(field);
      return typed.size > 0;
    };
    // A terminal takes its keys itself, without an `input` event.
    window.addEventListener("keydown", () => (typedAt = performance.now()), {
      capture: true,
      signal: life.signal,
    });
    keepAcrossClientSwap("typing-elsewhere", isTypingElsewhere, (was) => {
      awaitsFocus = was;
      for (const chosen of ["focusin", "pointerdown"]) {
        window.addEventListener(chosen, () => (awaitsFocus = false), {
          capture: true,
          once: true,
          signal: life.signal,
        });
      }
    });
    window.addEventListener(
      "input",
      (event) => {
        typedAt = performance.now();
        holdsText();
        const field = typedField(event);
        if (field) typed.add(field);
        const dialog =
          event.target instanceof Element &&
          event.target.closest('[data-slot$="dialog-popup"]:not([data-app-modal])');
        if (dialog) typed.add(dialog);
      },
      { capture: true, signal: life.signal },
    );
    const save = () => {
      // A feature that has not loaded since the last swap still has its state in `saved`.
      const state = { ...readSaved() };
      for (const [name, read] of views) state[name] = read();
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state, encode));
      } catch {
        // Drafts are saved on their own; losing a scroll position must not hold a build back.
      }
    };
    window.addEventListener(
      CLIENT_SWAP_EVENT,
      (event) => {
        // Saved before answering: going back to the bundled client does not wait for an answer.
        save();
        // And again as the page goes: after a refusal that can be much later, and a draft that was
        // sent since must not come back.
        window.addEventListener("pagehide", save, { signal: life.signal });
        if (
          performance.now() - typedAt < TYPING_PAUSE_MS ||
          holdsText() ||
          holds.some((isBusy) => isBusy()) ||
          // Whatever stops a tab from closing, such as an unsaved workflow, would cancel the reload.
          !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
        ) {
          event.preventDefault();
        }
      },
      { signal: life.signal },
    );
    return () => life.abort();
  }

  return {
    /**
     * True while this page is new and nothing has the focus that a terminal or a field had on the
     * page before. Keys pressed now were meant for that, so they must not reach a message.
     */
    awaitsFocusAfterClientSwap: () => awaitsFocus,
    holdClientSwapWhile,
    keepAcrossClientSwap,
    keepMapAcrossClientSwap,
    startClientSwap,
  };
}

export const {
  awaitsFocusAfterClientSwap,
  holdClientSwapWhile,
  keepAcrossClientSwap,
  keepMapAcrossClientSwap,
  startClientSwap,
} = createClientSwap();
