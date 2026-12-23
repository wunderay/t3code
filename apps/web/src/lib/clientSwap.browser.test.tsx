import { createHashHistory } from "@tanstack/react-router";
import { CLIENT_READY_SCRIPT, CLIENT_STARTED_SCRIPT } from "@t3tools/shared/clientSwap";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import indexHtml from "../../index.html?raw";
import { Checkbox } from "../components/ui/checkbox";
import { Dialog, DialogPopup } from "../components/ui/dialog";
import { Route } from "../routes/__root";
import { createClientSwap } from "./clientSwap";
import { followServedClient } from "./servedClient";

const STORAGE_KEY = "t3code:client-swap-view";

function openPage() {
  const page = createClientSwap();
  return { ...page, [Symbol.dispose]: page.startClientSwap() };
}
const askToSwap = (): boolean => window.eval(CLIENT_READY_SCRIPT);
const hasStarted = (): boolean => window.eval(CLIENT_STARTED_SCRIPT);

function addField(tag: "input" | "textarea", inputType = "text") {
  const field = document.createElement(tag);
  if (field instanceof HTMLInputElement) field.type = inputType;
  document.body.append(field);
  return {
    field,
    type(value: string) {
      field.value = value;
      field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
    },
    [Symbol.dispose]: () => field.remove(),
  };
}

describe("client swap", () => {
  it("has the next page say why it loads, and only that one", () => {
    const script = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map(([, code]) => code!)
      .find((code) => code.includes("boot-shell-changed"))!;
    const saysSo = () => {
      const page = new DOMParser().parseFromString(indexHtml, "text/html");
      let later!: () => void;
      new Function("document", "setTimeout", script)(page, (run: () => void) => (later = run));
      const changed = page.getElementById("boot-shell-changed")!;
      expect(changed.textContent).not.toContain("t3 live rollback");
      later();
      expect(changed.textContent).toContain("t3 live rollback");
      return !changed.hidden;
    };
    expect(saysSo()).toBe(false);
    using before = openPage();
    before.keepMapAcrossClientSwap("positions", new Map());
    askToSwap();
    expect(saysSo()).toBe(true);
    createClientSwap().keepMapAcrossClientSwap("positions", new Map());
    expect(saysSo()).toBe(false);
  });

  it("carries view state to the next page, once", () => {
    const positions = new Map([["thread", { rowId: "row-9", open: new Set(["run-1"]) }]]);
    {
      using before = openPage();
      before.keepMapAcrossClientSwap("positions", positions);
      expect(askToSwap()).toBe(true);
    }
    const restored = new Map();
    {
      using after = openPage();
      after.keepMapAcrossClientSwap("positions", restored);
    }
    expect(restored).toEqual(positions);
    const later = new Map();
    using reloaded = openPage();
    reloaded.keepMapAcrossClientSwap("positions", later);
    expect(later.size).toBe(0);
  });

  it("keeps the state of a feature that did not load between two swaps", () => {
    const drafts = new Map([["thread", "Remember this"]]);
    {
      using first = openPage();
      first.keepMapAcrossClientSwap("drafts", drafts);
      expect(askToSwap()).toBe(true);
    }
    {
      using _second = openPage();
      expect(askToSwap()).toBe(true);
    }
    using third = openPage();
    const restored = new Map();
    third.keepMapAcrossClientSwap("drafts", restored);
    expect(restored).toEqual(drafts);
  });

  it("opens normally when the saved view cannot be read", () => {
    sessionStorage.setItem(STORAGE_KEY, "{");
    using _saved = { [Symbol.dispose]: () => sessionStorage.removeItem(STORAGE_KEY) };
    using page = openPage();
    const restored = new Map();
    page.keepMapAcrossClientSwap("positions", restored);
    expect(restored.size).toBe(0);
  });

  it("swaps without the view when storage is full", () => {
    using _page = openPage();
    using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(askToSwap()).toBe(true);
  });

  it("saves the view even while it asks to wait", () => {
    const positions = new Map([["thread", 40]]);
    {
      using busy = openPage();
      busy.keepMapAcrossClientSwap("positions", positions);
      busy.holdClientSwapWhile(() => true);
      expect(askToSwap()).toBe(false);
    }
    const restored = new Map();
    using after = openPage();
    after.keepMapAcrossClientSwap("positions", restored);
    expect(restored).toEqual(positions);
  });

  it("does not bring back a draft that was sent after it asked to wait", () => {
    const drafts = new Map([["sent", "old"]]);
    {
      using busy = openPage();
      busy.keepMapAcrossClientSwap("drafts", drafts);
      busy.holdClientSwapWhile(() => true);
      expect(askToSwap()).toBe(false);
      drafts.delete("sent");
      drafts.set("kept", "new");
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
    }
    const restored = new Map();
    using after = openPage();
    after.keepMapAcrossClientSwap("drafts", restored);
    expect([...restored]).toEqual([["kept", "new"]]);
  });

  it("saves nothing for a page that was never asked to swap", () => {
    using page = openPage();
    page.keepMapAcrossClientSwap("positions", new Map([["thread", 40]]));
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("waits while a feature is busy", () => {
    using page = openPage();
    let uploading = true;
    page.holdClientSwapWhile(() => uploading);
    expect(askToSwap()).toBe(false);
    uploading = false;
    expect(askToSwap()).toBe(true);
  });

  // The workflow editor blocks this way while it has unsaved changes.
  it("waits for whatever would cancel the reload", () => {
    using _page = openPage();
    const history = createHashHistory();
    using _history = { [Symbol.dispose]: () => history.destroy() };
    let dirty = true;
    history.block({ blockerFn: () => true, enableBeforeUnload: () => dirty });
    expect(askToSwap()).toBe(false);
    dirty = false;
    expect(askToSwap()).toBe(true);
  });

  it("waits for a pause in typing", () => {
    using _page = openPage();
    using _timers = fakeTimers();
    using search = addField("input", "search");
    search.type("find");
    expect(askToSwap()).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(askToSwap()).toBe(true);
  });

  it("waits for a pause in typing where a terminal takes the keys itself", async () => {
    using _page = openPage();
    using terminal = addField("textarea");
    terminal.field.addEventListener("keydown", (event) => event.preventDefault());
    terminal.field.focus();
    using _timers = fakeTimers();
    await userEvent.keyboard("ls");
    expect(terminal.field.value).toBe("");
    expect(askToSwap()).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(askToSwap()).toBe(true);
  });

  // Keys pressed while the next page loads would otherwise go to an agent, with the draft.
  it.each([
    ["terminal", ""],
    ["composer", "composer"],
  ])("knows whether the keys were for a %s", (place, area) => {
    const elsewhere = place !== "composer";
    using field = addField("textarea");
    using other = addField("textarea");
    field.field.dataset.workspaceArea = area;
    {
      using _before = openPage();
      field.field.focus();
      expect(askToSwap()).toBe(true);
    }
    field.field.blur();
    using after = openPage();
    expect(after.awaitsFocusAfterClientSwap()).toBe(elsewhere);
    other.field.focus();
    expect(after.awaitsFocusAfterClientSwap()).toBe(false);
  });

  it.each(["cleared", "closed"])("waits until typed text is %s", (end) => {
    using _page = openPage();
    using _timers = fakeTimers();
    using comment = addField("textarea");
    comment.type("half a comment");
    vi.advanceTimersByTime(3000);
    expect(askToSwap()).toBe(false);
    if (end === "closed") comment.field.remove();
    else comment.type("");
    vi.advanceTimersByTime(3000);
    expect(askToSwap()).toBe(true);
  });

  it.each([
    ["a filled-in dialog closes, also when a step hides the field", {}, false],
    ["nothing in Settings, which save at once", { "data-app-modal": "" }, true],
  ])("waits until %s", async (_name, props, swaps) => {
    using _page = openPage();
    const dialog = (step: "fields" | "summary" | null) => (
      <Dialog open={step !== null}>
        <DialogPopup {...props}>
          {step === "fields" ? <Checkbox aria-label="Include tests" /> : "Summary"}
        </DialogPopup>
      </Dialog>
    );
    await using screen = await render(dialog("fields"));
    const field = document.querySelector<HTMLElement>('[role="checkbox"]')!;
    expect(askToSwap()).toBe(true);
    using _timers = fakeTimers();
    await act(() => field.click());
    await screen.rerender(dialog("summary"));
    vi.advanceTimersByTime(3000);
    expect(askToSwap()).toBe(swaps);
    await screen.rerender(dialog(null));
    await act(() => vi.advanceTimersByTime(3000));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(askToSwap()).toBe(true);
  });
});

describe("a started client", () => {
  const addRoot = (html = "") => {
    const container = document.createElement("div");
    container.id = "root";
    container.innerHTML = html;
    return container;
  };

  it("draws more than its loading screen", () => {
    const loading = new DOMParser().parseFromString(indexHtml, "text/html").getElementById("root");
    using page = { root: addRoot(), [Symbol.dispose]: () => page.root.remove() };
    document.body.append(page.root);
    expect(hasStarted()).toBe(false);
    page.root.innerHTML = loading!.innerHTML;
    expect(page.root.childElementCount).toBeGreaterThan(0);
    expect(hasStarted()).toBe(false);
    page.root.innerHTML = "<main></main>";
    expect(hasStarted()).toBe(true);
  });

  it("is taken back by a tab once its server gives out another one", async () => {
    using _timers = fakeTimers();
    let served = "broken";
    using _fetch = vi
      .spyOn(window, "fetch")
      .mockImplementation(
        async () =>
          new Response(`<script type="module" crossorigin src="/assets/${served}.js"></script>`),
      );
    const start = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map(([, script]) => script!)
      .find((script) => script.includes("a client that does not start"))!;
    const reload = vi.fn();
    const openTab = () => new Function("location", start)({ reload });
    using page = {
      root: addRoot(),
      script: document.createElement("script"),
      [Symbol.dispose]() {
        page.root.remove();
        page.script.remove();
        sessionStorage.clear();
      },
    };
    page.script.setAttribute("type", "application/json");
    page.script.setAttribute("src", "/assets/broken.js");
    document.body.append(page.root);
    const wait = () => vi.advanceTimersByTimeAsync(10_000);

    openTab();
    await wait();
    expect(window.fetch).not.toHaveBeenCalled();

    // The tab reloads for the build, whose client then draws nothing.
    followServedClient({ onHeld: vi.fn(), onDone: vi.fn(), reload });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    document.head.append(page.script);
    openTab();
    await wait();
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalledTimes(2));
    expect(reload).toHaveBeenCalledTimes(1);
    served = "installed";
    await wait();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));

    page.root.innerHTML = "<main></main>";
    await wait();
    const asked = vi.mocked(window.fetch).mock.calls.length;
    await wait();
    expect(window.fetch).toHaveBeenCalledTimes(asked);
  });

  it("is not on its crash screen", async () => {
    const CrashScreen = Route.options.errorComponent as React.ComponentType<{ error: Error }>;
    await using screen = await render(<CrashScreen error={new Error("Broken")} />, {
      container: addRoot(),
    });
    await expect.element(screen.getByText("Something went wrong.")).toBeVisible();
    expect(hasStarted()).toBe(false);
  });
});
