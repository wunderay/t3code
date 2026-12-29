import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import {
  queuedRunEditDraftId,
  useComposerDraftStore,
  partializeComposerDraftStoreState,
} from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { pinnedAccountAtom } from "./chatViewSend";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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

it("keeps named and Automatic queued picks after reload without changing the live account", async () => {
  const route = "queued-account-isolation";
  const target = queuedRunEditDraftId(
    { environmentId: EnvironmentId.make("queue-env"), threadId: ThreadId.make("queue-thread") },
    "queue-run",
  );
  const [personal, office] = deriveProviderInstanceEntries(
    ["Personal", "Work"].map((displayName, index) => ({
      instanceId: index === 0 ? home! : work!,
      driver: ProviderDriverKind.make("codex"),
      displayName,
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "sample", name: "Sample model", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    })),
  );
  const provider = { ...personal!, displayName: "ChatGPT", balancedAccounts: [personal!, office!] };
  appAtomRegistry.set(pinnedAccountAtom(route), { account: work!, threadAccount: home });
  useComposerDraftStore.getState().setPrompt(target, "queued message");
  useComposerDraftStore
    .getState()
    .setModelSelection(target, { instanceId: home!, model: "sample" });
  function Picker({ editing }: { editing: boolean }) {
    const [pin, pick] = usePinnedAccount(
      route,
      home,
      editing ? { target, accountPinned: true } : undefined,
    );
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={home!}
        model="sample"
        lockedProvider={null}
        instanceEntries={[provider]}
        modelOptionsByInstance={new Map([[home!, provider.models]])}
        pinnedAccountId={pin}
        onInstanceModelChange={() => {}}
        onSelectAccount={(_, account) => pick(account?.instanceId ?? null)}
      />
    );
  }
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Picker editing />
    </AppAtomRegistryProvider>,
  );
  const openAccounts = async () => {
    if (!page.getByRole("button", { name: "ChatGPT", exact: true }).query())
      await screen.getByRole("button", { name: "Sample model" }).click();
    await userEvent.hover(page.getByRole("button", { name: "ChatGPT", exact: true }));
  };
  await openAccounts();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Personal", exact: true }))
    .toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Personal", exact: true }).click();
  expect(useComposerDraftStore.getState().getComposerDraft(target)?.queuedAccountPin).toBe(home);
  await openAccounts();
  await page.getByRole("menuitemradio", { name: "Automatic", exact: true }).click();
  expect(useComposerDraftStore.getState().getComposerDraft(target)?.queuedAccountPin).toBe(null);
  const merge = useComposerDraftStore.persist.getOptions().merge!;
  useComposerDraftStore.setState(
    merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    ),
  );
  await openAccounts();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Automatic", exact: true }))
    .toHaveAttribute("aria-checked", "true");
  await screen.getByRole("button", { name: "Sample model" }).click();
  await expect
    .element(page.getByRole("button", { name: "ChatGPT", exact: true }))
    .not.toBeInTheDocument();
  await screen.rerender(
    <AppAtomRegistryProvider>
      <Picker editing={false} />
    </AppAtomRegistryProvider>,
  );
  await openAccounts();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Work", exact: true }))
    .toHaveAttribute("aria-checked", "true");
  expect(appAtomRegistry.get(pinnedAccountAtom(route))?.account).toBe(work);
  expect(useComposerDraftStore.getState().getComposerDraft(target)?.activeProvider).toBe(home);
});
