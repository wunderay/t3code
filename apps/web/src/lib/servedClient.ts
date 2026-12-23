import { CLIENT_SWAP_EVENT } from "@t3tools/shared/clientSwap";

const RELOADED_FOR_KEY = "t3code:reloaded-for-client";
const RETRY_MS = 5000;

/** The files of the build that a built page names. Empty for a page from a dev server. */
const filesOf = (page: Document) =>
  [...page.querySelectorAll("script[src], link[href]")]
    .map((element) => element.getAttribute("src") ?? element.getAttribute("href")!)
    .filter((file) => file.startsWith("/assets/"));

/** The files of the client this page's server gives out now, or null when they are this page's. */
async function findNewerClient(signal: AbortSignal): Promise<string | null> {
  const response = await fetch("/", { cache: "no-store", signal });
  if (!response.ok) throw new Error(`The server answered ${response.status}.`);
  const served = filesOf(new DOMParser().parseFromString(await response.text(), "text/html"));
  const own = new Set(filesOf(document));
  return served.some((file) => !own.has(file)) ? served.join() : null;
}

/** False when this tab reloaded for `client` before: something else keeps it from loading. */
function mayReloadFor(client: string): boolean {
  try {
    if (sessionStorage.getItem(RELOADED_FOR_KEY) === client) return false;
    sessionStorage.setItem(RELOADED_FOR_KEY, client);
    return true;
  } catch {
    // Without storage nothing would stop a tab that reloads again and again.
    return false;
  }
}

/**
 * Loads the client the server gives out now, if this page is another one, as soon as a reload
 * loses nothing. `onHeld` hears once that it has to wait; `onDone` that nothing is left to do here.
 */
export function followServedClient(options: {
  readonly onHeld: () => void;
  readonly onDone: () => void;
  readonly reload: () => void;
}): () => void {
  const life = new AbortController();
  let client: string | undefined;
  let held = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const attempt = async () => {
    try {
      const found = client ?? (await findNewerClient(life.signal));
      if (life.signal.aborted) return;
      if (found === null) return options.onDone();
      client = found;
    } catch {
      if (life.signal.aborted) return;
    }
    if (client !== undefined) {
      if (window.dispatchEvent(new Event(CLIENT_SWAP_EVENT, { cancelable: true }))) {
        options.onDone();
        if (mayReloadFor(client)) options.reload();
        return;
      }
      if (!held) options.onHeld();
      held = true;
    }
    retry = setTimeout(() => void attempt(), RETRY_MS);
  };
  void attempt();
  return () => {
    life.abort();
    clearTimeout(retry);
  };
}
