import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { usePinnedAccount } from "./usePinnedAccount";

const [work, home, spare] = ["work", "home", "spare"].map((id) => ProviderInstanceId.make(id));

function Probe({ thread, on }: { thread: string; on: ProviderInstanceId | undefined }) {
  const [account, pick] = usePinnedAccount(thread, on);
  return <button onClick={() => pick(home!)}>{account ?? "none"}</button>;
}

it("a picked account ends when the thread leaves it, also for the one it came from", async () => {
  await using screen = await render(<Probe thread="a" on={work} />, { router: false });
  const shown = screen.getByRole("button");
  await expect.element(shown).toHaveTextContent("none");
  await shown.click();
  await expect.element(shown).toHaveTextContent("home");

  await screen.rerender(<Probe thread="a" on={home} />);
  await expect.element(shown).toHaveTextContent("home");
  await screen.rerender(<Probe thread="b" on={work} />);
  await expect.element(shown).toHaveTextContent("none");
  await screen.rerender(<Probe thread="a" on={work} />);
  await expect.element(shown).toHaveTextContent("none");
});

it("a picked account ends when the thread moves to a third one before reaching it", async () => {
  await using screen = await render(<Probe thread="c" on={work} />, { router: false });
  const shown = screen.getByRole("button");
  await shown.click();
  await expect.element(shown).toHaveTextContent("home");
  await screen.rerender(<Probe thread="c" on={spare} />);
  await expect.element(shown).toHaveTextContent("none");
});
