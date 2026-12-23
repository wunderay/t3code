import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { NoCloudSessions } from "./CloudSessionsPage";

it.each([
  ["pending", { data: null, error: null, isPending: true }, "skeleton"],
  ["retrying after a failure", { data: null, error: "Offline", isPending: true }, "nothing"],
  ["failed", { data: null, error: "Offline", isPending: false }, "nothing"],
  ["not connected", { data: null, error: null, isPending: false }, "nothing"],
  ["empty", { data: { sessions: [] }, error: null, isPending: false }, "empty"],
  ["empty and refreshing", { data: { sessions: [] }, error: null, isPending: true }, "empty"],
])("%s", async (_, query, shown) => {
  await using screen = await render(<NoCloudSessions query={query} />);
  const skeleton = screen.getByRole("status", { name: "Loading cloud sessions…" });
  const empty = screen.getByText("No cloud sessions yet.");
  expect(skeleton.query() !== null).toBe(shown === "skeleton");
  expect(empty.query() !== null).toBe(shown === "empty");
});
