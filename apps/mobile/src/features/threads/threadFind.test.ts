import { describe, expect, it } from "vite-plus/test";

import { INITIAL_THREAD_FIND_CURSOR, stepThreadFindCursor, matchExcerpt } from "./threadFind";

it("highlights the requested literal occurrence and skips text that does not match", () => {
  expect(matchExcerpt(["a.b and ", "a.b and A.B again"], "a.b", 2)).toEqual([
    "a.b and ",
    "A.B",
    " again",
  ]);
  expect(matchExcerpt(["aab"], "a.b", 0)).toBeNull();
  expect(matchExcerpt(["one"], "one", 1)).toBeNull();
});

describe("stepThreadFindCursor", () => {
  const shown = { entryId: "message-2", occurrence: 1 };

  it("steps from the match on screen once the server answered", () => {
    expect(stepThreadFindCursor(INITIAL_THREAD_FIND_CURSOR, shown, true, 1)).toEqual({
      start: shown,
      offset: 1,
    });
    expect(
      stepThreadFindCursor(
        { start: { entryId: "message-1", occurrence: 0 }, offset: 3 },
        shown,
        true,
        -1,
      ),
    ).toEqual({ start: shown, offset: -1 });
  });

  it("adds up presses made before the server answered", () => {
    const pending = { start: { entryId: "message-1", occurrence: 0 }, offset: 1 };
    expect(stepThreadFindCursor(pending, shown, false, 1)).toEqual({
      start: pending.start,
      offset: 2,
    });
  });

  it("stays put without a match to step from", () => {
    expect(stepThreadFindCursor(INITIAL_THREAD_FIND_CURSOR, null, true, 1)).toBe(
      INITIAL_THREAD_FIND_CURSOR,
    );
  });
});
