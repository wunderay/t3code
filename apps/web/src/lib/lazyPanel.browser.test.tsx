import { expect, it } from "vite-plus/test";

import { act, render } from "../../test/render";
import { lazyPanel } from "./lazyPanel";

it("shows the fallback only until the chunk is there, and never again", async () => {
  const chunk = Promise.withResolvers<{ default: () => string }>();
  const Panel = lazyPanel(() => chunk.promise).withFallback(() => "fallback");
  await using first = await render(<Panel />);
  expect(first.container.textContent).toBe("fallback");
  await act(async () => chunk.resolve({ default: () => "content" }));
  expect(first.container.textContent).toBe("content");
  await using second = await render(<Panel />);
  expect(second.container.textContent).toBe("content");
});
