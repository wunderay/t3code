import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const saved = vi.hoisted(() => ({ environments: [] as Array<{ environmentId: string }> }));

vi.mock("../../components/ui/Loading", () => ({
  LoadingLine: () => null,
  SkeletonRows: () => null,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("react-native", () => ({
  View: ({ children }: { readonly children?: ReactNode }) => children,
}));
vi.mock("react-native-safe-area-context", () => ({}));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({}));
vi.mock("../../components/ui/AppSymbol", () => ({}));
vi.mock("../../components/ui/AppText", () => ({}));
vi.mock("../../components/ui/ListChoiceRow", () => ({}));
vi.mock("../../components/ui/Sheet", () => ({}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { readonly label: string }) => <button>{label}</button>,
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => ({
    environment: { capabilities: { peerLinks: true } },
    settings: { linkedEnvironmentsEnabled: true },
  }),
}));
vi.mock("../../state/environments", () => ({ useEnvironments: () => saved }));
vi.mock("../../state/peerLinks", () => ({
  peerLinkEnvironment: { link: { permissionAtom: () => null } },
}));
vi.mock("../../state/peerPairingCode", () => ({}));
vi.mock("../../state/query", () => ({}));
vi.mock("../../state/session", () => ({}));
vi.mock("../../state/use-atom-command", () => ({}));
vi.mock("../settings/components/SettingsSection", () => ({}));
vi.mock("../threads/LinkRequestCard", () => ({}));

import { LinkSeveralEnvironmentsAction } from "./LinkSeveralEnvironments";

function renderWithSavedMachines(count: number) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saved.environments = Array.from({ length: count }, (_, index) => ({
    environmentId: `machine-${index}`,
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <LinkSeveralEnvironmentsAction
        environmentId={EnvironmentId.make("machine-0")}
        environmentLabel="Mac"
      />,
    ),
  );
  return {
    text: container.textContent,
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("offers a way to link when this app knows one other machine and nothing is linked", () => {
  {
    using screen = renderWithSavedMachines(2);
    expect(screen.text).toBe("Link another machine to Mac…");
  }
  using alone = renderWithSavedMachines(1);
  expect(alone.text).toBe("");
});
