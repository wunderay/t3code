import { useState } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useLatestEdit } from "./ThreadIsolationPolicyFields";

// The built app runs this hook through React Compiler: a choice was saved but never shown.
function Choice() {
  const [stored, setStored] = useState("listed");
  const [fail, setFail] = useState<(() => void) | null>(null);
  const { value, edit } = useLatestEdit(stored, (_next, _previous, options) =>
    setFail(() => options.onFailed),
  );
  return (
    <>
      <output>{value}</output>
      <button type="button" onClick={() => edit(() => "provider")}>
        pick
      </button>
      <button type="button" onClick={() => fail?.()}>
        fail
      </button>
      <button type="button" onClick={() => setStored("any")}>
        elsewhere
      </button>
    </>
  );
}

it("shows an edit at once, the stored value when its write fails, and a value written elsewhere", async () => {
  await using screen = await render(<Choice />);
  const shown = screen.getByRole("status");

  await screen.getByRole("button", { name: "pick" }).click();
  await expect.element(shown).toHaveTextContent("provider");

  await screen.getByRole("button", { name: "fail" }).click();
  await expect.element(shown).toHaveTextContent("listed");

  await screen.getByRole("button", { name: "elsewhere" }).click();
  await expect.element(shown).toHaveTextContent("any");
});
