import type { EnvironmentId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type PressableProps = { children: ReactNode; disabled?: boolean; onPress: () => void };

vi.mock("react-native", () => ({
  Pressable: ({ children, disabled, onPress }: PressableProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-haptics", () => ({}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => null,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h1>{title}</h1>
      {children}
    </section>
  ),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
// The atom stands in for the server; figma was signed in from this thread.
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    typeof atom === "string" ? atom === "plugin:design:figma" : undefined,
}));
// The sign-in sheet reads server settings to offer Turn off; this viewer may not change them.
vi.mock("../../state/server", () => ({
  serverEnvironment: { settingsValueAtom: () => null, updateSettings: {} },
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => false }));
vi.mock("../../state/threads", () => ({
  threadEnvironment: {
    mcpSignInStart: {},
    mcpSignInComplete: {},
    mcpSignedInAtom: (_environmentId: string, input: { server: string }) => input.server,
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

import { McpSignInListSheet } from "./McpSignInSheet";

describe("McpSignInListSheet", () => {
  it("lists each grouped server and opens the sign-in of the one tapped", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <McpSignInListSheet
          environmentId={"env-1" as EnvironmentId}
          threadId={"thread-1" as ThreadId}
          providerThreadId={"provider-thread-1" as ProviderThreadId}
          servers={["plugin:design:figma", "plugin:design:notion"]}
          noticeAt={0}
          onClose={() => {}}
        />,
      ),
    );
    expect(container.querySelectorAll("button")).toHaveLength(2);
    const row = (server: string) =>
      [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith(server),
      );
    const figma = row("plugin:design:figma");
    const notion = row("plugin:design:notion");
    expect([figma?.textContent, figma?.disabled]).toEqual(["plugin:design:figmaSigned in", true]);
    expect([notion?.textContent, notion?.disabled]).toEqual(["plugin:design:notionSign in", false]);
    act(() => notion!.click());
    expect(container.querySelector("h1")?.textContent).toBe("Sign in to plugin:design:notion");
  });
});
