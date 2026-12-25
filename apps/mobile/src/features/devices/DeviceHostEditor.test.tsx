import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, Button, check, update, identity, fields } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
  check: vi.fn(),
  update: vi.fn(),
  identity: vi.fn(),
  fields: new Map<string, (value: string) => void>(),
}));
vi.mock("react-native", () => ({ View: Children }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "lab" }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: Children }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: Button }));
vi.mock("../../components/ui/ListRowLayout", () => ({ ListRowLayout: Children }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
  }: {
    actions: Array<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    actions.map(({ id, title }) => (
      <Button
        key={id}
        label={title}
        onPress={() => onPressAction({ nativeEvent: { event: id } })}
      />
    )),
}));
vi.mock("../../state/device", () => ({
  deviceEnvironment: { easAccount: check, simlockIdentity: identity },
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { updateSettings: update } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (cmd: unknown) => cmd }));
vi.mock("../browser/PreviewControls", () => ({
  PreviewControls: Children,
  previewSucceeded: () => true,
  PreviewField: ({
    label,
    onChangeText,
  }: {
    label: string;
    onChangeText: (value: string) => void;
  }) => {
    fields.set(label, onChangeText);
    return null;
  },
}));

const { DeviceHostEditor } = await import("./DeviceHostEditor");

async function renderEditor(editing: "simlock" | "eas") {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <DeviceHostEditor
        environmentId={"lab" as EnvironmentId}
        settings={DEFAULT_SERVER_SETTINGS}
        editing={editing}
        onClose={vi.fn()}
      />,
    ),
  );
  const press = (label: string) =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === label)!
        .click(),
    );
  return { container, press, close: () => act(async () => root.unmount()) };
}
it("saves the selected Expo project, allows resetting it and drops stale account results", async () => {
  check.mockResolvedValue({
    value: { signedInAs: "Tester", apps: [{ id: "sample", fullName: "@lab/app" }] },
  });
  update.mockResolvedValue({});
  const { container, press, close } = await renderEditor("eas");
  try {
    await press("Check account");
    await press("@lab/app");
    await press("Save host");
    expect(update.mock.lastCall?.[0].input.patch.easDeviceHosts[0].appId).toBe("sample");
    await press("From the thread's project");
    await press("Save host");
    expect(update.mock.lastCall?.[0].input.patch.easDeviceHosts[0].appId).toBeUndefined();
    await act(async () => fields.get("Expo access token")!("replacement"));
    expect(container.textContent).not.toContain("@lab/app");
    expect(container.textContent).not.toContain("Tester");
  } finally {
    await close();
  }
});
it("never checks a replacement gateway with a token typed for its predecessor", async () => {
  identity.mockResolvedValue({ value: { signedInAs: "Tester", gatewayUrl: "https://two.test" } });
  const { press, close } = await renderEditor("simlock");
  try {
    await act(async () => fields.get("Gateway URL")!("https://one.test"));
    await act(async () => fields.get("Agent token")!("fixture"));
    await act(async () => fields.get("Gateway URL")!("https://two.test"));
    await press("Test connection");
    expect(identity.mock.lastCall?.[0].input).toEqual({
      hostId: undefined,
      gatewayUrl: "https://two.test",
      agentToken: undefined,
    });
  } finally {
    await close();
  }
});
