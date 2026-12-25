import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, Button, commands, list, providers, save } = vi.hoisted(() => {
  const command = () => Object.assign(vi.fn(), { permissionAtom: () => true });
  const list = command(),
    providers = command(),
    save = command();
  return {
    Children: ({ children }: { children?: ReactNode }) => children,
    Button: ({
      label,
      onPress,
      disabled,
    }: {
      label: string;
      onPress: () => void;
      disabled?: boolean;
    }) => (
      <button disabled={disabled} onClick={onPress}>
        {label}
      </button>
    ),
    commands: {
      acceptAcpRegistryUrlAuth: command(),
      logoutAcpRegistry: command(),
      listAcpRegistrySessions: list,
      importAcpRegistrySession: command(),
      deleteAcpRegistrySession: command(),
      listAcpRegistryProviders: providers,
      setAcpRegistryProvider: save,
      disableAcpRegistryProvider: command(),
    },
    list,
    providers,
    save,
  };
});
vi.mock("react-native", () => ({ View: Children }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: Button }));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: Button }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label }: { label: string }) => label,
}));
vi.mock("../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("../../lib/openExternalUrl", () => ({}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "lab", id: "project", title: "Lab", workspaceRoot: "/lab" }],
}));
vi.mock("../../state/server", () => ({ serverEnvironment: commands }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./ProviderSettingsPage", () => ({
  SettingsTextInput: () => null,
  SettingsError: () => null,
}));
vi.mock("../../i18n/messages", () => ({ m: () => "" }));

const { AcpRegistrySettings } = await import("./AcpRegistrySettings");

it("keeps paginated native sessions and the editor through an ACP provider refresh", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (ready: boolean | undefined) =>
    root.render(
      <AcpRegistrySettings
        environmentId={"lab" as EnvironmentId}
        disabled={false}
        provider={
          ready === undefined
            ? undefined
            : ({
                instanceId: "sample",
                auth: {},
                ...(ready
                  ? { nativeSessions: { canList: true }, configurableProviders: true }
                  : {}),
              } as ServerProvider)
        }
      />,
    );
  const press = (label: string) =>
    Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent === label)!
      .click();
  const success = (value: unknown) => ({ _tag: "Success", value });
  const page = (title: string, nextCursor: string | null) =>
    success({ sessions: [{ sessionId: title, title }], nextCursor });
  list.mockResolvedValueOnce(page("One", "")).mockResolvedValueOnce(page("Two", null));
  providers.mockResolvedValue(
    success({
      providers: [
        {
          providerId: "palette",
          supported: ["openai"],
          current: { apiType: "openai", baseUrl: "http://127.0.0.1/" },
        },
      ],
    }),
  );
  const write = Promise.withResolvers<unknown>();
  save.mockReturnValueOnce(write.promise);
  try {
    await act(async () => render(true));
    await act(async () => press("Native sessions"));
    await act(async () => press("Load more"));
    expect(list.mock.lastCall?.[0].input.cursor).toBe("");
    expect(container.textContent).not.toContain("Load more");
    await act(async () => press("Configure providers"));
    await act(async () => press("Save"));
    await act(async () => render(false));
    await act(async () => render(undefined));
    expect(container.textContent).toContain("Two");
    await act(async () => render(true));
    await act(async () => write.resolve(success({ configured: true })));
    expect(providers).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("One");
    expect(container.textContent).toContain("Two");
    expect(container.textContent).toContain("Disable");
  } finally {
    act(() => root.unmount());
  }
});
