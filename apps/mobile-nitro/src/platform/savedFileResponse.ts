import type { T3Platform } from "app-t3platform";

/** Holds the copies of hosts' files, in the cache folder. */
export const SAVED_FILES_FOLDER = "saved-files";

// Only downloaded UUIDs, never the index or any other part of the app cache.
const SAVED_FILE = new RegExp(
  `^file:///(?:[^?#]*/)?t3code/(${SAVED_FILES_FOLDER}/[a-f0-9-]{36}(?:\\.[a-z0-9]{1,10})?)(?:[?#]|$)`,
);
export const savedFilePath = (url: string) => SAVED_FILE.exec(url)?.[1];

/**
 * Nitro UI's fetch cannot open file URLs on Android. Let viewers check the size before
 * requesting bytes, just as they can with the live file.
 */
export async function savedFileResponse(
  url: string,
  init: RequestInit | undefined,
  disk: Pick<T3Platform, "cacheFilesSize" | "cacheFileUrl" | "readCacheFileBytes">,
): Promise<Response> {
  const path = savedFilePath(url);
  if (path === undefined) throw new TypeError("Only saved files open from this device.");
  init?.signal?.throwIfAborted();
  const size = await disk.cacheFilesSize(path);
  if (size === 0 && !(await disk.cacheFileUrl(path))) throw new Error("The saved file is missing.");
  const rangeEnd = /^bytes=0-(\d+)$/.exec(new Headers(init?.headers).get("range") ?? "")?.[1];
  const length = rangeEnd === undefined ? size : Math.min(size, Number(rangeEnd) + 1);
  init?.signal?.throwIfAborted();
  const arrayBuffer = async () => {
    init?.signal?.throwIfAborted();
    const bytes = await disk.readCacheFileBytes(path, length);
    init?.signal?.throwIfAborted();
    return bytes;
  };
  // Nitro UI has no Response constructor.
  return {
    ok: true,
    status: length < size ? 206 : 200,
    url,
    headers: new Headers({
      "content-length": String(length),
      ...(length < size ? { "content-range": `bytes 0-${length - 1}/${size}` } : {}),
    }),
    body: null,
    arrayBuffer,
    text: async () => new TextDecoder().decode(await arrayBuffer()),
  } as unknown as Response;
}
