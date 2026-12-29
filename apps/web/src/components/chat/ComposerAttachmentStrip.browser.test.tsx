import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  DraftId,
} from "../../composerDraftStore";
import {
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerPromptActions,
} from "./ComposerAttachmentStrip";
import {
  DEFAULT_UNIFIED_SETTINGS,
  type ThreadIsolationGroup,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { cdp, page } from "vite-plus/test/browser";
import { ThreadIsolationSection } from "../settings/ThreadIsolationSettings";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { ThreadIsolationDialogHost } from "./ThreadIsolationDialog";

const policy = { ...DEFAULT_UNIFIED_SETTINGS.threadIsolationPolicy, keptFolders: ["/srv/cache"] };
const sandboxDisabled = vi.hoisted(() => ({ value: false }));
const groups = vi.hoisted(() => ({ value: {} as Record<string, ThreadIsolationGroup> }));
const updateSettings = vi.hoisted(() =>
  vi.fn((_patch: unknown, options?: { onSaved?: () => void }) => options?.onSaved?.()),
);
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useUpdateEnvironmentSettings: () => updateSettings,
  useEnvironmentSettings: (
    _environment: unknown,
    select: (settings: UnifiedSettings) => unknown = (s) => s,
  ) =>
    select({
      ...DEFAULT_UNIFIED_SETTINGS,
      threadIsolation: true,
      threadIsolationPolicy: policy,
      threadIsolationGroups: groups.value,
      threadIsolationOverrides: sandboxDisabled.value
        ? { [ThreadId.make("thread")]: { disabled: true } }
        : {},
    }),
}));

vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useServerConfigs: () =>
    new Map([
      [
        EnvironmentId.make("environment"),
        {
          environment: { platform: { os: "windows" } },
          homeDirectory: "C:\\Users\\Some One",
          threadIsolation: {
            supportsOptOut: true,
            supportsGroups: true,
            backend: "srt",
            srt: { notIsolated: {} },
            docker: { notIsolated: {}, unavailable: "Docker is not running" },
          },
        },
      ],
    ]),
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));

it("places Sandbox after Attach files, toggles isolation, and opens sandbox options", async () => {
  await page.viewport(1024, 1000);
  updateSettings.mockClear();
  sandboxDisabled.value = false;
  const threadRef = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
  };
  const showActions = (isolationThread: typeof threadRef | null) => (
    <AppAtomRegistryProvider>
      <ThreadIsolationDialogHost />
      <ComposerPromptActions
        key={sandboxDisabled.value ? "sandbox-off" : "sandbox-on"}
        showAttach
        isolationThread={isolationThread}
        onOpenPicker={() => {}}
      />
    </AppAtomRegistryProvider>
  );
  await using screen = await render(showActions(threadRef));
  const attach = screen.getByRole("button", { name: "Attach files" }).element();
  const sandbox = screen.getByRole("button", { name: /^Sandbox\./ });
  expect(attach.nextElementSibling).toContainElement(sandbox.element());
  expect(attach.getBoundingClientRect().right).toBeLessThanOrEqual(
    sandbox.element().getBoundingClientRect().left,
  );
  expect(sandbox.element().querySelector("svg")).toHaveClass("fill-current");
  await expect.element(sandbox).toHaveAccessibleName(/Shared folders: 1/);
  const anchor = sandbox.element().getBoundingClientRect();
  await sandbox.click();
  const menu = page.getByRole("dialog");
  await expect.element(menu).toHaveAttribute("data-side", "bottom");
  expect(menu.element().getBoundingClientRect().top).toBeCloseTo(anchor.top, 0);
  expect(menu.element().getBoundingClientRect().left).toBeCloseTo(anchor.left, 0);
  expect(updateSettings).not.toHaveBeenCalled();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByText("/srv/cache")).toBeVisible();
  await expect.element(page.getByText("Always writable")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Remove /srv/cache" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Use settings defaults" })).toBeDisabled();
  const clickInPlace = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true });
    const rect = () => button.element().getBoundingClientRect().toJSON();
    const before = rect();
    await button.click();
    expect(rect(), name).toEqual(before);
  };
  await clickInPlace("Off");
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith(
    {
      threadIsolationOverrides: { [threadRef.threadId]: { disabled: true } },
    },
    expect.anything(),
  );
  await expect.element(page.getByRole("button", { name: "Provider only" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Use settings defaults" }).click();
  await page.getByRole("button", { name: "Set Allowed hosts for this thread" }).click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationOverrides: { [threadRef.threadId]: { hosts: [] } } },
    expect.anything(),
  );
  await page.getByRole("button", { name: "Reset Allowed hosts" }).click();
  await clickInPlace("On");
  await page.getByText(/^Advanced/).click();
  await clickInPlace("Docker");
  await clickInPlace("Provider only");
  expect(updateSettings).toHaveBeenLastCalledWith(
    {
      threadIsolationOverrides: {
        [threadRef.threadId]: { backend: "docker", network: "provider" },
      },
    },
    expect.anything(),
  );
  await page.viewport(390, 600);
  // The menu takes the new height only on the resize event, which can come after this returns.
  await expect.poll(() => menu.element().getBoundingClientRect().bottom).toBeLessThan(600);
  const advanced = page.getByText(/^Advanced/);
  advanced.element().scrollIntoView({ block: "center" });
  const top = advanced.element().getBoundingClientRect().top;
  // In the scroll's own task, before its scroll event: CI once clicked that early.
  (advanced.element() as HTMLElement).click();
  await expect.element(page.getByRole("button", { name: "Docker" })).not.toBeInTheDocument();
  expect(advanced.element().getBoundingClientRect().top).toBe(top);
  await page.getByRole("button", { name: "Done" }).click();
  await page.viewport(1024, 1000);
  sandboxDisabled.value = true;
  await screen.rerender(showActions(threadRef));
  const noSandbox = screen.getByRole("button", { name: /^No sandbox\./ });
  expect(noSandbox.element().querySelector("svg")).not.toHaveClass("fill-current");
  await screen.rerender(showActions(null));
  await expect.element(noSandbox).not.toBeInTheDocument();
});

it("flips sandbox sections and scrolls from the button on a short screen", async () => {
  await page.viewport(1024, 1000);
  sandboxDisabled.value = false;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <div className="fixed bottom-4 left-3">
        <ComposerPromptActions
          showAttach={false}
          isolationThread={{
            environmentId: EnvironmentId.make("environment"),
            threadId: ThreadId.make("thread"),
          }}
          onOpenPicker={() => {}}
        />
      </div>
    </AppAtomRegistryProvider>,
  );
  const sandbox = screen.getByRole("button", { name: /^Sandbox\./ });
  const anchor = sandbox.element().getBoundingClientRect();
  await sandbox.click();
  const menu = page.getByRole("dialog");
  await expect.element(menu).toHaveAttribute("data-side", "top");
  await expect.poll(() => menu.element().getBoundingClientRect().left).toBeCloseTo(anchor.left, 0);
  expect(menu.element().getBoundingClientRect().bottom).toBeCloseTo(anchor.bottom, 0);
  await page.viewport(390, 340);
  await expect
    .poll(() => menu.element().getBoundingClientRect().bottom)
    .toBeCloseTo(sandbox.element().getBoundingClientRect().bottom, 0);
  const rect = menu.element().getBoundingClientRect();
  expect(rect.top).toBeGreaterThanOrEqual(0);
  expect(rect.right).toBeLessThanOrEqual(390);
  const done = page.getByRole("button", { name: "Done" }).element().getBoundingClientRect();
  const off = page
    .getByRole("button", { name: "Off", exact: true })
    .element()
    .getBoundingClientRect();
  const advanced = page.getByText(/^Advanced/).element();
  expect(done.bottom).toBeLessThanOrEqual(rect.bottom);
  expect(off.bottom).toBeLessThan(done.top);
  expect(off.top).toBeGreaterThan(rect.top);
  expect(advanced.getBoundingClientRect().top).toBeLessThan(rect.top);
  advanced.scrollIntoView({ block: "nearest" });
  expect(advanced.getBoundingClientRect().top).toBeGreaterThanOrEqual(rect.top);
  await page.getByRole("button", { name: "Done" }).click();
  await page.viewport(1024, 1000);
});

it("adds an allowed host and disables isolation without resetting access rules", async () => {
  sandboxDisabled.value = false;
  updateSettings.mockClear();
  await using screen = await render(
    <ThreadIsolationSection environmentId={EnvironmentId.make("environment")} />,
  );
  await screen.getByRole("textbox", { name: "Add to allowed hosts" }).fill("api.example.com:443");
  await screen.getByRole("button", { name: "Add", exact: true }).first().click();
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith(
    { threadIsolationPolicy: { hosts: ["api.example.com:443"] } },
    expect.anything(),
  );
  updateSettings.mockClear();
  await screen.getByRole("button", { name: "Off", exact: true }).click();
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ threadIsolation: false });
});

it("moves one folder between read, write and persistent access without duplicate grants", async () => {
  sandboxDisabled.value = false;
  updateSettings.mockClear();
  await using screen = await render(
    <ThreadIsolationSection environmentId={EnvironmentId.make("environment")} />,
  );
  const path = "/srv/project assets";
  const folderField = screen.getByRole("textbox", { name: "Add to shared folders" });
  await folderField.fill(path);
  // Leaving the field adds what was typed.
  (folderField.element() as HTMLInputElement).blur();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { readableFolders: [path] } },
    expect.anything(),
  );
  await screen
    .getByRole("group", { name: path })
    .getByRole("button", { name: "Write", exact: true })
    .click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { readableFolders: [], writableFolders: [path] } },
    expect.anything(),
  );
  await screen.getByRole("switch", { name: "Keep access to " + path }).click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { keptFolders: ["/srv/cache", path], writableFolders: [] } },
    expect.anything(),
  );
  await screen
    .getByRole("group", { name: path })
    .getByRole("button", { name: "Read", exact: true })
    .click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { keptFolders: ["/srv/cache"], readableFolders: [path] } },
    expect.anything(),
  );
  await screen.getByRole("button", { name: "Remove " + path }).click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { readableFolders: [] } },
    expect.anything(),
  );
});

it("shares adb and DevTools with every thread by default, switched off or on in one write", async () => {
  sandboxDisabled.value = false;
  updateSettings.mockClear();
  await using screen = await render(
    <ThreadIsolationSection environmentId={EnvironmentId.make("environment")} />,
  );
  await expect.element(screen.getByRole("switch", { name: "Android emulators" })).toBeChecked();
  await screen.getByRole("switch", { name: "Browser DevTools" }).click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { sharedPorts: ["5037"] } },
    expect.anything(),
  );
  await screen.getByRole("textbox", { name: "Add to other ports" }).fill("8081");
  // Leaving the field adds what was typed.
  await screen.getByText("Shared programs").click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { sharedPorts: ["5037", "8081"] } },
    expect.anything(),
  );
});

it("blocks a path for every sandboxed thread from Settings", async () => {
  sandboxDisabled.value = false;
  updateSettings.mockClear();
  await using screen = await render(
    <ThreadIsolationSection environmentId={EnvironmentId.make("environment")} />,
  );
  const blockedField = screen.getByRole("textbox", { name: "Add to blocked paths" });
  await blockedField.fill(".env");
  (blockedField.element() as HTMLInputElement).blur();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationPolicy: { deniedPaths: [".env"] } },
    expect.anything(),
  );
});

it("adds, edits and switches on an allow group in Settings, and in a thread with one click", async () => {
  sandboxDisabled.value = false;
  groups.value = {};
  updateSettings.mockClear();
  const environmentId = EnvironmentId.make("environment");
  {
    await using screen = await render(<ThreadIsolationSection environmentId={environmentId} />);
    // Nothing is allowed until the owner adds it, and adding it switches it on nowhere.
    expect(updateSettings).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Mobile app (Android)" }).click();
    const [patch] = updateSettings.mock.lastCall as [
      { threadIsolationGroups: Record<string, ThreadIsolationGroup> },
    ];
    expect(Object.keys(patch)).toEqual(["threadIsolationGroups"]);
    const sdk = "C:\\Users\\Some One\\AppData\\Local\\Android\\Sdk";
    const [added] = Object.values(patch.threadIsolationGroups);
    expect(added).toMatchObject({
      name: "Mobile app (Android)",
      readableFolders: [sdk],
      writableFolders: ["C:\\Users\\Some One\\.gradle-sandbox"],
      sharedPorts: ["5037"],
    });
    expect(added?.environment).toContain("ANDROID_HOME=" + sdk);
    groups.value = { mobile: added! };
  }
  {
    await using screen = await render(<ThreadIsolationSection environmentId={environmentId} />);
    await screen.getByRole("switch", { name: "Mobile app (Android)" }).click();
    expect(updateSettings).toHaveBeenLastCalledWith(
      { threadIsolationPolicy: { groups: ["mobile"] } },
      expect.anything(),
    );
    await screen.getByText("Edit Mobile app (Android)").click();
    await screen.getByRole("button", { name: "Remove api.expo.dev:443" }).click();
    const name = screen.getByRole("textbox", { name: "Group name" });
    await name.fill("Phone");
    (name.element() as HTMLInputElement).blur();
    expect(updateSettings).toHaveBeenLastCalledWith(
      {
        threadIsolationGroups: {
          mobile: {
            ...groups.value.mobile,
            name: "Phone",
            hosts: groups.value.mobile!.hosts.filter((host) => host !== "api.expo.dev:443"),
          },
        },
      },
      expect.anything(),
    );
  }
  const threadRef = { environmentId, threadId: ThreadId.make("thread") };
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <ThreadIsolationDialogHost />
      <ComposerPromptActions showAttach isolationThread={threadRef} onOpenPicker={() => {}} />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: /^Sandbox\./ }).click();
  await expect.element(page.getByText("Edit Mobile app (Android)")).not.toBeInTheDocument();
  await page.getByRole("switch", { name: "Mobile app (Android)" }).click();
  expect(updateSettings).toHaveBeenLastCalledWith(
    { threadIsolationOverrides: { [threadRef.threadId]: { groups: ["mobile"] } } },
    expect.anything(),
  );
  groups.value = {};
});

it("lays a right-to-left attached file name out right to left", async () => {
  const name = "تقرير المبيعات للربع الأول من السنة المالية الحالية.pdf";
  const file = {
    type: "file",
    id: "file-1",
    name,
    mimeType: "application/pdf",
    sizeBytes: 5,
    file: new File(["%PDF-"], name, { type: "application/pdf" }),
  } satisfies ComposerFileAttachment;
  await using screen = await render(
    <ComposerAttachmentFileList
      files={[file]}
      resolvedTheme="light"
      supportsAttachmentUploads={false}
      maxFileAttachmentBytes={null}
      fileStagingLimit={null}
      environmentId={EnvironmentId.make("environment")}
      attachmentDraftTarget={DraftId.make("draft")}
      canOperateThread
      onPreviewFile={() => {}}
      onRemoveFile={() => {}}
    />,
  );
  await expect.element(screen.getByText(name, { exact: true })).toHaveAttribute("dir", "rtl");
});

it("opens a picture tapped in the middle on touch screens instead of removing it", async () => {
  await using _touch = {
    [Symbol.asyncDispose]: async () => {
      await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
    },
  };
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const image: ComposerImageAttachment = {
    type: "image",
    id: "image-1",
    name: "picture.png",
    mimeType: "image/png",
    sizeBytes: 1,
    previewUrl: "data:image/png;base64,AAAA",
    file: new File(["image"], "picture.png", { type: "image/png" }),
  };
  await using screen = await render(
    <ComposerAttachmentMediaRow
      images={[image]}
      expandedImages={[image]}
      preparingImages={[]}
      videos={[]}
      pendingSnapShotAnimations={[]}
      pendingSnapShotIds={[]}
      uncommittedSnapShotIds={[]}
      nonPersistedImageIds={[]}
      snapShotAnimations={false}
      supportsAttachmentUploads={false}
      maxFileAttachmentBytes={null}
      environmentId={EnvironmentId.make("environment")}
      attachmentDraftTarget={DraftId.make("draft")}
      canOperateThread
      onCopySnapshot={async () => {}}
      onSaveImageEdit={async () => null}
      onExpandImage={() => {}}
      onFileOpen={() => {}}
      onRemoveImage={() => {}}
      onRemoveFile={() => {}}
    />,
  );
  const preview = screen.getByRole("button", { name: "Preview picture.png" }).element();
  const remove = screen.getByRole("button", { name: "Remove picture.png" }).element();
  const buttonAtCenterOf = (element: Element) => {
    const box = element.getBoundingClientRect();
    return document
      .elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      ?.closest("button");
  };
  expect(buttonAtCenterOf(preview)).toBe(preview);
  expect(buttonAtCenterOf(remove)).toBe(remove);
});
