import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeSavedFileStorage } from "./saved-file-storage";

const disk = {
  root: "",
  free: 1_000,
  download: vi.fn<(path: string, signal: AbortSignal) => Promise<void>>(),
};

/** expo-file-system over a folder of this computer. */
const fileSystem = async () => {
  class Entry {
    readonly path: string;
    constructor(parent: { readonly path: string }, name: string) {
      this.path = NodePath.join(parent.path, name);
    }
    get name() {
      return NodePath.basename(this.path);
    }
    get parentDirectory() {
      return { path: NodePath.dirname(this.path) };
    }
    get exists() {
      return NodeFS.existsSync(this.path);
    }
    get uri() {
      return `file://${this.name}`;
    }
    delete() {
      NodeFS.rmSync(this.path, { recursive: true });
    }
  }
  class File extends Entry {
    static downloadFileAsync = (_: string, target: File, options: { signal: AbortSignal }) =>
      disk.download(target.path, options.signal);
    get size() {
      return NodeFS.statSync(this.path).size;
    }
    create() {
      NodeFS.writeFileSync(this.path, "");
    }
    text = async () => NodeFS.readFileSync(this.path, "utf8");
    write = async (contents: string) => NodeFS.writeFileSync(this.path, contents);
    moveSync(target: File) {
      NodeFS.renameSync(this.path, target.path);
    }
    open() {
      const bytes = NodeFS.readFileSync(this.path);
      return { readBytes: async (length: number) => bytes.subarray(0, length), close: () => {} };
    }
  }
  class Directory extends Entry {
    create() {
      NodeFS.mkdirSync(this.path, { recursive: true });
    }
    list() {
      return NodeFS.readdirSync(this.path).map((name) => new Entry(this, name));
    }
  }
  return {
    Directory,
    File,
    FileMode: { ReadOnly: "r" },
    Paths: {
      get cache() {
        return { path: disk.root };
      },
      get availableDiskSpace() {
        return disk.free;
      },
    },
  } as unknown as typeof import("expo-file-system");
};
const makeStorage = () => makeSavedFileStorage(fileSystem);

beforeEach(() => {
  disk.root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "saved-files-"));
  disk.free = 1_000;
  disk.download.mockReset().mockImplementation(async (path) => {
    NodeFS.writeFileSync(path, "# Notes");
  });
});
afterEach(() => NodeFS.rmSync(disk.root, { recursive: true }));

const saved = () => NodeFS.readdirSync(NodePath.join(disk.root, "saved-files")).toSorted();
const input = { name: "notes.md", url: "https://host.test/notes", size: 7 };

it.effect("keeps a download until it is removed", () =>
  Effect.gen(function* () {
    const storage = makeStorage();
    expect(yield* storage.download(input)).toBe(7);
    expect(yield* storage.url("notes.md", "text/markdown")).toBe("file://notes.md");
    expect(new TextDecoder().decode((yield* storage.read("notes.md", 3))!)).toBe("# N");
    yield* storage.remove(["notes.md", "never-saved"]);
    expect(yield* storage.url("notes.md", "text/markdown")).toBeNull();
    expect(yield* storage.read("notes.md", 3)).toBeNull();
  }),
);

it.effect("leaves nothing of a download that fails, and tells a full device apart", () =>
  Effect.gen(function* () {
    const storage = makeStorage();
    disk.download.mockImplementation(async (path) => {
      NodeFS.writeFileSync(path, "# N");
      throw new Error("response has status: 404");
    });
    expect((yield* Effect.flip(storage.download(input))).isDeviceFull).toBeUndefined();
    expect(saved()).toEqual([]);
    disk.free = 3;
    expect((yield* Effect.flip(storage.download(input))).isDeviceFull).toBe(true);
    disk.download.mockRejectedValueOnce(new Error("ENOSPC: no space left on device"));
    expect((yield* Effect.flip(storage.download({ ...input, size: undefined }))).isDeviceFull).toBe(
      true,
    );
  }),
);

it.effect("has cleaned up a stopped download before the next one can use its name", () =>
  Effect.gen(function* () {
    const storage = makeStorage();
    const started = Promise.withResolvers<void>();
    disk.download.mockImplementation((path, signal) => {
      NodeFS.writeFileSync(path, "# N");
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => setTimeout(() => reject(new Error("aborted")), 5)),
      );
    });
    const fiber = yield* Effect.forkChild(storage.download(input));
    yield* Effect.promise(() => started.promise);
    yield* Fiber.interrupt(fiber);
    expect(saved()).toEqual([]);
  }),
);

it.effect("changes the index one after another, and drops files that outlived it", () =>
  Effect.gen(function* () {
    NodeFS.mkdirSync(NodePath.join(disk.root, "saved-files"));
    NodeFS.writeFileSync(NodePath.join(disk.root, "saved-files", "orphan.png"), "");
    const storage = makeStorage();
    yield* Effect.forEach(
      ["a", "b", "c"],
      (letter) => storage.updateIndex((current) => `${current ?? ""}${letter}`),
      { concurrency: "unbounded" },
    );
    expect(saved()).toEqual(["index.json"]);
    expect(yield* makeStorage().updateIndex(() => null)).toBe("abc");
  }),
);
