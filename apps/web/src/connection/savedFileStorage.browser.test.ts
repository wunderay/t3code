import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { savedFileStorage } from "./savedFileStorage";

const save = (name: string, body: string, type = "") =>
  Effect.acquireUseRelease(
    Effect.sync(() => URL.createObjectURL(new Blob([body], { type }))),
    (url) => savedFileStorage.download({ name, url, size: body.length }),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );

const open = (url: string) =>
  fetch(url).then(
    async (response) => [response.headers.get("content-type"), await response.text()],
    () => "gone",
  );

it.effect("deletes files without an index along with creating one, and none after that", () =>
  Effect.gen(function* () {
    yield* save("orphan", "old");
    yield* savedFileStorage.updateIndex(() => null);
    expect(yield* savedFileStorage.read("orphan", 3)).not.toBeNull();
    expect(yield* savedFileStorage.updateIndex((index) => index ?? "")).toBe("");
    expect(yield* savedFileStorage.read("orphan", 3)).toBeNull();
    yield* save("listed", "new");
    yield* savedFileStorage.updateIndex((index) => `${index}`);
    expect(yield* savedFileStorage.read("listed", 3)).not.toBeNull();
  }),
);

it.effect("keeps a download, opens it as the type asked for, and forgets it once removed", () =>
  Effect.gen(function* () {
    expect(yield* save("notes.md", "# Notes", "text/html")).toBe(7);
    const url = yield* savedFileStorage.url("notes.md", "text/markdown");
    // Viewers append their own query, which must not break the URL.
    expect(yield* Effect.promise(() => open(`${url}?file-revision=2`))).toEqual([
      "text/markdown",
      "# Notes",
    ]);
    expect(new TextDecoder().decode((yield* savedFileStorage.read("notes.md", 3))!)).toBe("# N");

    yield* savedFileStorage.remove(["notes.md"]);
    expect(yield* savedFileStorage.url("notes.md", "text/markdown")).toBeNull();
    expect(yield* savedFileStorage.read("notes.md", 3)).toBeNull();
    expect(yield* Effect.promise(() => open(url!))).toBe("gone");
  }),
);

it.effect("saves nothing of a download that fails", () =>
  Effect.gen(function* () {
    const url = new URL("/missing-file", window.location.href).href.replace(/^http/, "blob:http");
    const error = yield* Effect.flip(
      savedFileStorage.download({ name: "failed", url, size: undefined }),
    );
    expect(error.isDeviceFull).toBeUndefined();
    expect(yield* savedFileStorage.read("failed", 1)).toBeNull();
  }),
);

it.effect("applies index changes one after another", () =>
  Effect.gen(function* () {
    yield* savedFileStorage.updateIndex(() => "");
    yield* Effect.forEach(
      ["a", "b", "c"],
      (letter) => savedFileStorage.updateIndex((current) => `${current}${letter}`),
      { concurrency: "unbounded" },
    );
    const index = yield* savedFileStorage.updateIndex(() => null);
    expect([...(index ?? "")].toSorted()).toEqual(["a", "b", "c"]);
  }),
);
