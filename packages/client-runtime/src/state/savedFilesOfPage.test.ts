import { expect, it } from "@effect/vitest";

import { v2MessageRow, v2Projection } from "./orchestrationV2TestFixtures.ts";
import { savedFileKey, savedFilesOfPage } from "./savedFilesOfPage.ts";

const root = "/workspace/project";
const { thread } = v2Projection;

const reply = (text: string, ordinal: number) => {
  const row = v2MessageRow(text, ordinal);
  if (row.item.type !== "user_message") return row;
  const { createdBy: _by, creationSource: _source, inputIntent: _intent, ...item } = row.item;
  return {
    ...row,
    item: { ...item, type: "assistant_message" as const, streaming: false, attachments: [] },
  };
};
const files = (visibleTurnItems: Parameters<typeof savedFilesOfPage>[0]["visibleTurnItems"]) =>
  savedFilesOfPage({ thread, visibleTurnItems }, root).map(({ fileName, mimeType }) => [
    fileName,
    mimeType,
  ]);

it("lists the files that replies name, the newest reply's first and each once", () => {
  expect(
    files([
      reply("Old: `src/old.ts` and [notes](docs/notes.md)", 1),
      reply("![shot](/tmp/shot.png) [notes](./docs/notes.md) [web](https://example.test/a.md)", 2),
    ]).map(([name]) => name),
  ).toEqual(["shot.png", "notes.md", "old.ts"]);
});

it("lists no file that only the user's own message names", () => {
  expect(files([v2MessageRow("Read `src/app.ts`", 1)])).toEqual([]);
});

it("opens a copy as what its extension says, never as what a sender declares", () => {
  const row = reply("See", 1);
  if (row.item.type !== "assistant_message") throw new Error("Expected a reply.");
  const attachment = {
    type: "file" as const,
    id: "attachment-1",
    name: "report.pdf",
    mimeType: "text/html",
    sizeBytes: 1,
  };
  expect(files([{ ...row, item: { ...row.item, attachments: [attachment] } }])).toEqual([
    ["report.pdf", "application/pdf"],
  ]);
});

it("finds one copy for every way to name a file, inside its own thread's folder", () => {
  const key = (path: string, threadRoot = root) =>
    savedFileKey({ _tag: "workspace-file", threadId: thread.id, path }, () => threadRoot);
  const named = savedFileKey(
    { _tag: "draft-workspace-file", cwd: root, path: "docs/../docs/notes.md" },
    () => null,
  );
  expect(key("docs/notes.md")).toBe(named);
  expect(key(`${root}/docs/notes.md`)).toBe(named);
  expect(key("docs/notes.md", "/workspace/other")).not.toBe(named);
});
