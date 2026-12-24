import { expect, it } from "vite-plus/test";

import {
  answerBackgroundSync,
  askBackgroundSync,
  readBackgroundSyncPrompt,
  subscribeBackgroundSyncPrompt,
} from "./backgroundSyncPrompt";

it("asks one question at a time and drops an answer meant for another", async () => {
  expect(await askBackgroundSync("upload", 3)).toBeNull();

  const unsubscribe = subscribeBackgroundSyncPrompt(() => {});
  const upload = askBackgroundSync("upload", 3_000_000);
  const download = askBackgroundSync("download", null);
  const first = readBackgroundSyncPrompt().question!;
  expect(first).toMatchObject({ kind: "upload", bytes: 3_000_000 });

  answerBackgroundSync(first.id + 1, { accept: true, dontAskAgain: false });
  expect(readBackgroundSyncPrompt().question).toBe(first);
  answerBackgroundSync(first.id, { accept: false, dontAskAgain: true });
  expect(await upload).toEqual({ accept: false, dontAskAgain: true });

  expect(readBackgroundSyncPrompt()).toMatchObject({
    open: true,
    question: { kind: "download", bytes: null },
  });
  // With no dialog left to answer it, the question goes unanswered rather than declined.
  unsubscribe();
  expect(await download).toBeNull();
  expect(readBackgroundSyncPrompt()).toEqual({ question: null, open: false });
});
