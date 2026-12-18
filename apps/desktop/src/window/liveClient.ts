export function liveClient() {
  let active: string | undefined;
  let checking = false;
  return {
    directory: () => active,
    async poll(
      root: string,
      read: (path: string) => Promise<string | undefined>,
      allowed: () => boolean,
      reload: () => void,
    ) {
      if (checking || !allowed()) return;
      checking = true;
      try {
        const marker = (await read(root + "/current"))?.trim();
        if (!marker || !/^[A-Za-z0-9-]{1,80}$/u.test(marker)) return;
        const next = marker === "bundled" ? undefined : root + "/" + marker;
        if (next === active) return;
        if (next) {
          const html = await read(next + "/index.html");
          if (!html) return;
          const entries = [
            ...html.matchAll(
              /<(?:script|link)\b[^>]*\b(?:src|href)="\/?(assets\/[\w./-]+\.(?:js|css))"/gu,
            ),
          ];
          if (!entries.some((entry) => entry[1]?.endsWith(".js"))) return;
          for (const [, file] of entries) {
            if (!file || file.includes("..") || !(await read(next + "/" + file))) return;
          }
        }
        if (!allowed() || (await read(root + "/current"))?.trim() !== marker || !allowed()) return;
        const previous = active;
        active = next;
        try {
          reload();
        } catch (error) {
          active = previous;
          throw error;
        }
      } finally {
        checking = false;
      }
    },
  };
}

export const desktopClient = liveClient();
