/** Upload: this device's new background may go to the hosts. Download: another device's may come here. */
export interface BackgroundSyncQuestion {
  /** Names the question, so an answer reaches only the one that was on screen. */
  readonly id: number;
  readonly kind: "upload" | "download";
  readonly bytes: number | null;
}

export interface BackgroundSyncAnswer {
  readonly accept: boolean;
  readonly dontAskAgain: boolean;
}

/** `open` goes false on an answer while `question` stays, so the closing dialog keeps its text. */
export interface BackgroundSyncPromptState {
  readonly question: BackgroundSyncQuestion | null;
  readonly open: boolean;
}

let state: BackgroundSyncPromptState = { question: null, open: false };
let lastId = 0;
const pending: Array<{
  readonly question: BackgroundSyncQuestion;
  readonly resolve: (answer: BackgroundSyncAnswer | null) => void;
}> = [];
const listeners = new Set<() => void>();

function publish(next: BackgroundSyncPromptState): void {
  state = next;
  for (const listener of listeners) listener();
}

function showNext(): void {
  const next = pending[0];
  publish(next ? { question: next.question, open: true } : { ...state, open: false });
}

export function readBackgroundSyncPrompt(): BackgroundSyncPromptState {
  return state;
}

/** Only the dialog host subscribes; when it unmounts, open questions go unanswered. */
export function subscribeBackgroundSyncPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    for (const { resolve } of pending.splice(0)) resolve(null);
    state = { question: null, open: false };
  };
}

/** Answers the question `id` names; an answer to one no longer shown is dropped. */
export function answerBackgroundSync(id: number, answer: BackgroundSyncAnswer): void {
  if (pending[0]?.question.id !== id) return;
  pending.shift()!.resolve(answer);
  showNext();
}

/** Resolves the person's answer, or null when no dialog host can ask them. */
export function askBackgroundSync(
  kind: BackgroundSyncQuestion["kind"],
  bytes: number | null,
): Promise<BackgroundSyncAnswer | null> {
  if (listeners.size === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    pending.push({ question: { id: ++lastId, kind, bytes }, resolve });
    if (pending.length === 1) showNext();
  });
}
