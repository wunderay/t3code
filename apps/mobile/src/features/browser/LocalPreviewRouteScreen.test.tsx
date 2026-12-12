import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, loaded, forward } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  loaded: [] as string[],
  forward: vi.fn(),
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: Children }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: vi.fn() }) }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../state/entities", () => ({ useEnvironmentPreviewTunnelOff: () => false }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("./BrowserBar", () => ({
  BrowserChrome: (props: {
    bar: { canGoForward: boolean; onForward: () => void };
    children: (page: { topInset: number; onScrollDirection: () => void }) => ReactNode;
  }) => (
    <>
      {props.bar.canGoForward ? <button onClick={props.bar.onForward}>Forward</button> : null}
      {props.children({ topInset: 0, onScrollDirection: () => {} })}
    </>
  ),
}));
vi.mock("./TunnelWebView", () => ({
  TunnelWebView: ({
    url,
    ref,
    onNavigationChange,
  }: {
    url: string;
    ref: { current: { goForward: () => void } };
    onNavigationChange: (next: { url: string; canGoForward: boolean }) => void;
  }) => {
    loaded.push(url);
    ref.current = { goForward: forward };
    return <button onClick={() => onNavigationChange({ url, canGoForward: true })}>History</button>;
  },
}));

import { LocalPreviewRouteScreen } from "./LocalPreviewRouteScreen";

it("gives the webview only web addresses from the route, on open and on a later link", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const show = (url: string) => {
    loaded.length = 0;
    act(() =>
      root.render(<LocalPreviewRouteScreen route={{ params: { environmentId: "env-1", url } }} />),
    );
    return loaded.at(-1);
  };

  try {
    expect(show("http://0.0.0.0:5173/app")).toBe("http://localhost:5173/app");
    expect(show("javascript:document.title='x'")).toBe("");
    expect(show("https://example.com/docs")).toBe("https://example.com/docs");
    expect(show("file:///data/local/tmp/a.html")).toBe("");
    expect(show("intent://example.com#Intent;scheme=http;end")).toBe("");
  } finally {
    act(() => root.unmount());
  }
});

it("offers Forward when the webview reports history ahead and delegates to the native view", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <LocalPreviewRouteScreen
          route={{ params: { environmentId: "env-1", url: "http://localhost:3000/" } }}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Forward");
    act(() => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Forward");
    act(() => container.querySelector("button")!.click());
    expect(forward).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});
