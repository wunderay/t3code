import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { savedFileResponse } from "../platform/savedFileResponse.ts";
import { makeSavedFileStorage } from "./savedFileStorage.ts";

function makeDisk() {
  const files = new Map<string, Uint8Array>();
  const cancels = new Map<string, () => void>();
  const read = (path: string) => files.get(path);
  const write = (path: string, text: string) =>
    void files.set(path, new TextEncoder().encode(text));
  const disk = {
    download: async (path: string) => write(path, "# Notes"),
    cacheFilesSize: async (path: string) => read(path)?.byteLength ?? 0,
    readCacheFile: async (path: string) => {
      const bytes = read(path);
      return bytes && new TextDecoder().decode(bytes);
    },
    readCacheFileBytes: async (path: string, maxBytes?: number) =>
      read(path)!.slice(0, maxBytes).buffer as ArrayBuffer,
    writeCacheFile: async (path: string, text: string) => write(path, text),
    removeCacheFiles: async (path: string) => {
      for (const name of files.keys()) {
        if (name === path || name.startsWith(`${path}/`)) files.delete(name);
      }
    },
    cacheFileUrl: async (path: string) => (files.has(path) ? `file:///t3code/${path}` : undefined),
    downloadCacheFile: async (id: string, _url: string, path: string) => {
      const cancelled = new Promise<never>((_, reject) =>
        cancels.set(id, () => reject(new Error("cancelled"))),
      );
      await Promise.race([disk.download(path), cancelled]);
      return read(path)!.byteLength;
    },
    cancelUpload: (id: string) => cancels.get(id)?.(),
  };
  return { files, disk, write };
}

const input = {
  name: "1d4ee36c-9c47-4953-9462-64782a67ab67.md",
  url: "https://host.test/notes",
  size: 7,
};

it.effect("keeps a download, opens it by its URL, and forgets it once removed", () =>
  Effect.gen(function* () {
    const { disk } = makeDisk();
    const storage = makeSavedFileStorage(() => disk);
    expect(yield* storage.download(input)).toBe(7);
    const url = (yield* storage.url(input.name, "text/markdown"))!;
    expect(new TextDecoder().decode((yield* storage.read(input.name, 3))!)).toBe("# N");

    const open = (init?: RequestInit) => Effect.promise(() => savedFileResponse(url, init, disk));
    const whole = yield* open();
    expect([whole.ok, whole.headers.get("content-length")]).toEqual([true, "7"]);
    expect(yield* Effect.promise(() => whole.text())).toBe("# Notes");
    const start = yield* open({ headers: { Range: "bytes=0-2" } });
    expect(yield* Effect.promise(() => start.text())).toBe("# N");

    yield* storage.remove([input.name, "never-saved"]);
    expect(yield* storage.url(input.name, "text/markdown")).toBeNull();
    expect(yield* storage.read(input.name, 3)).toBeNull();
    yield* Effect.promise(() =>
      expect(savedFileResponse(url, undefined, disk)).rejects.toThrow(/missing/),
    );
  }),
);

it("opens nothing but saved files", async () => {
  const { disk } = makeDisk();
  for (const url of [
    "file:///t3code/env/shell.json",
    "file:///t3code/saved-files/../drafts",
    "file:///t3code/saved-files/index.json",
    `https://host.test/t3code/saved-files/${input.name}`,
  ]) {
    await expect(savedFileResponse(url, undefined, disk)).rejects.toThrow(/Only saved files/);
  }
});

it("opens a 500 MB saved file and reads only the prefix a text preview requests", async () => {
  const size = 500 * 1024 * 1024;
  const reads: Array<number | undefined> = [];
  const disk = {
    cacheFilesSize: async () => size,
    cacheFileUrl: async () => undefined,
    readCacheFileBytes: async (_path: string, length?: number) => {
      reads.push(length);
      return new ArrayBuffer(3);
    },
  };
  const url = `file:///cache/t3code/saved-files/${input.name}`;
  const file = await savedFileResponse(url, undefined, disk);
  expect([file.status, file.headers.get("content-length"), reads.length]).toEqual([
    200,
    String(size),
    0,
  ]);
  const range = await savedFileResponse(url, { headers: { Range: "bytes=0-2" } }, disk);
  expect(range.headers.get("content-range")).toBe(`bytes 0-2/${size}`);
  await range.arrayBuffer();
  expect(reads).toEqual([3]);
});

it.effect("tells a full device apart from a failed download", () =>
  Effect.gen(function* () {
    const { disk } = makeDisk();
    const storage = makeSavedFileStorage(() => disk);
    disk.download = async () => {
      throw new Error("The host answered 404");
    };
    expect((yield* Effect.flip(storage.download(input))).isDeviceFull).toBeUndefined();
    disk.download = async () => {
      throw new Error("write failed: ENOSPC (No space left on device)");
    };
    expect((yield* Effect.flip(storage.download(input))).isDeviceFull).toBe(true);
  }),
);

it.effect("cancels a stopped download and leaves nothing of it", () =>
  Effect.gen(function* () {
    const { disk, files, write } = makeDisk();
    const storage = makeSavedFileStorage(() => disk);
    const started = Promise.withResolvers<void>();
    disk.download = (path) => {
      write(path, "# N");
      started.resolve();
      return new Promise(() => {});
    };
    const fiber = yield* Effect.forkChild(storage.download(input));
    yield* Effect.promise(() => started.promise);
    yield* Fiber.interrupt(fiber);
    expect(files.size).toBe(0);
  }),
);

it.effect("changes the index one after another, and drops files that outlived it", () =>
  Effect.gen(function* () {
    const { disk, files, write } = makeDisk();
    write("saved-files/orphan.png", "old");
    const storage = makeSavedFileStorage(() => disk);
    yield* Effect.forEach(
      ["a", "b", "c"],
      (letter) => storage.updateIndex((current) => `${current ?? ""}${letter}`),
      { concurrency: "unbounded" },
    );
    expect([...files.keys()]).toEqual(["saved-files/index.json"]);
    expect(yield* makeSavedFileStorage(() => disk).updateIndex(() => null)).toBe("abc");
  }),
);
