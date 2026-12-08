// OSC 8 hyperlinks keep the whole URL even when the CLI wraps the visible text.
const OSC8_LINK = /\u001b\]8;[^;\u0007\u001b]*;(https?:\/\/[^\u0007\u001b]+)/g;
const ANSI = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const PLAIN_LINK = /https?:\/\/[^\s"'<>`]+/g;
const URL_CONTINUATION = /^[^\s"'<>`]+/;
// A help or docs link printed after the sign-in link must not be the one copied.
const SIGN_IN_PATH = /oauth|authori[sz]e|log-?in|sign-?in|device|[^/]\/auth(?:[/?#]|$)/i;

/** The sign-in link a CLI printed last, so it can be copied when no browser opens. */
export function lastSignInLink(output: string): string | undefined {
  const hyperlinks = [...output.matchAll(OSC8_LINK)].map((match) => match[1]!);
  return pickSignInLink(hyperlinks.length > 0 ? hyperlinks : plainLinks(output));
}

function pickSignInLink(links: ReadonlyArray<string>): string | undefined {
  return links.findLast((link) => SIGN_IN_PATH.test(link)) ?? links.at(-1);
}

// The sign-in terminal starts 80 columns wide and only grows with its panel.
const MIN_TERMINAL_WIDTH = 80;

/**
 * Plain URLs in the output. A URL that fills its line to the terminal's width continues on the next
 * line, because the terminal wrapped it.
 */
function plainLinks(output: string): string[] {
  const lines = output.replace(ANSI, "").split(/\r?\n|\r/);
  const width = Math.max(...lines.map((line) => line.length));
  const links: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    for (const match of lines[index]!.matchAll(PLAIN_LINK)) {
      let link = match[0];
      let line = lines[index]!;
      let reachesEnd = match.index + match[0].length === line.length;
      while (
        reachesEnd &&
        line.length === width &&
        width >= MIN_TERMINAL_WIDTH &&
        index + 1 < lines.length
      ) {
        const next = lines[index + 1]!;
        const continuation = next.match(URL_CONTINUATION)?.[0];
        if (!continuation || /^https?:\/\//.test(continuation)) break;
        link += continuation;
        index++;
        line = next;
        reachesEnd = continuation.length === next.length;
      }
      links.push(trimTrailingPunctuation(link));
    }
  }
  return links;
}

function trimTrailingPunctuation(link: string): string {
  const trimmed = link.replace(/[.,;:\]]+$/, "");
  // Keep a closing parenthesis the URL itself opened.
  return trimmed.endsWith(")") && !trimmed.includes("(") ? trimmed.slice(0, -1) : trimmed;
}
