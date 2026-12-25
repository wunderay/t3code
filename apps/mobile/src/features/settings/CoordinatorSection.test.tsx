import { DEFAULT_COORDINATOR_LABELS } from "@t3tools/contracts/coordinator";
import * as Cause from "effect/Cause";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    confirm: vi.fn(),
    alert: vi.fn(),
    execute: vi.fn(() => Promise.resolve({ _tag: "Success" })),
    inputs: new Map<string, (value: string) => void>(),
  },
}));

vi.mock("../../components/ui/Loading", () => ({
  LoadingLine: () => null,
  SkeletonRows: () => null,
}));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ confirm: mocks.confirm, alert: mocks.alert }));
const Input = ({
  accessibilityLabel,
  onChangeText,
}: {
  accessibilityLabel: string;
  onChangeText: (value: string) => void;
}) => {
  mocks.inputs.set(accessibilityLabel, onChangeText);
  return null;
};
vi.mock("react-native", () => ({
  View: Children,
  TextInput: Input,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "allowed" ? true : undefined),
}));
vi.mock("../../state/coordinator", () => ({
  coordinatorEnvironment: {
    board: () => "board",
    snapshot: () => ({}),
    command: { permissionAtom: () => "allowed" },
  },
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { configValueAtom: () => null } }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (target: unknown) =>
    target === "board"
      ? {
          data: {
            weights: { use: 1, time: 1 },
            limits: { inFlight: 1, perLogin: 3, localSlots: null },
            merged: [],
            kept: [{ threadId: "t", summary: "branch: new.txt" }],
            unresolved: [],
          },
        }
      : {
          data: {
            pause: { active: false },
            goals: [],
            cards: [],
            overrides: [],
            catalog: [],
            permissions: [],
            configuration: {
              enabled: false,
              coordinatorPaused: false,
              coordinatorThreadId: null,
              coordinatorProjectId: null,
              coordinatorTitle: null,
              labels: DEFAULT_COORDINATOR_LABELS,
            },
          },
          error: null,
        },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.execute }));
vi.mock("./CoordinatorDashboard", () => ({ CoordinatorDashboardSwitch: () => null }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => () => undefined,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "id" }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children, AppTextInput: Input }));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) =>
    options.map((option) => (
      <button key={option.value} onClick={() => onSelect(option.value)}>
        {option.label}
      </button>
    )),
}));
vi.mock("../../components/ui/Button", () => ({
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
}));

const { CoordinatorBoardSettings } = await import("./CoordinatorBoardSettings");
const { CoordinatorSection } = await import("./CoordinatorSection");

it("shows setup before enable and immediately explains a rejected configuration", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<CoordinatorSection environmentId={"lab" as never} />));
    const buttons = Array.from(container.querySelectorAll("button"));
    const enable = buttons.find((button) => button.textContent === "Enable Conductor")!;
    const setup = buttons.findIndex((button) => button.textContent === "Set Conductor model");
    expect(setup).toBeGreaterThanOrEqual(0);
    expect(setup).toBeLessThan(buttons.indexOf(enable));
    const detail = "Choose a provider and a model for the Conductor first.";
    mocks.execute.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail({ operation: "configure", reason: "invalid", detail }),
    } as { _tag: string });
    await act(async () => enable.click());
    expect(mocks.alert).toHaveBeenCalledWith("Could not complete the action.", detail);
  } finally {
    await act(async () => root.unmount());
  }
});

it("saves a given name with the stored plural when the hidden plural was cleared", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<CoordinatorSection environmentId={"environment" as never} />));
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === label,
    )!;
  await act(async () => mocks.inputs.get("Plural name")!(""));
  await act(async () => button("Given name (Claudia)").click());
  await act(async () => mocks.inputs.get("Name")!("Claudia"));
  expect(button("Save titles").disabled).toBe(false);
  await act(async () => button("Save titles").click());
  expect(mocks.execute).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: {
        type: "configure",
        configuration: {
          labels: {
            ...DEFAULT_COORDINATOR_LABELS,
            coordinatorSingular: "Claudia",
            coordinatorNameKind: "given",
          },
        },
      },
    }),
  );
  await act(async () => root.unmount());
});

it("preserves untouched limits, clears blanks and only removes a confirmed worktree with the summary shown", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const send = vi.fn(async () => true);
  await act(async () =>
    root.render(
      <CoordinatorBoardSettings
        environmentId={"environment" as never}
        disabled={false}
        send={send}
      />,
    ),
  );
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === label,
    )!;
  await act(async () => container.querySelector("button")!.click());
  await act(async () => mocks.inputs.get("Work in flight at once")!("1.5"));
  expect(button("Save limits").disabled).toBe(true);
  await act(async () => mocks.inputs.get("Work in flight at once")!(""));
  await act(async () => button("Save limits").click());
  expect(send).toHaveBeenCalledWith({ type: "board.limits", limits: { perLogin: 3 } });
  await act(async () => button("Remove…").click());
  expect(send).toHaveBeenCalledTimes(1);
  const dialog = mocks.confirm.mock.lastCall![0];
  expect(dialog.message).toContain("branch: new.txt");
  await act(async () => dialog.onConfirm());
  expect(send).toHaveBeenLastCalledWith({
    type: "worktree.remove",
    threadId: "t",
    shown: "branch: new.txt",
  });
  await act(async () => root.unmount());
});
