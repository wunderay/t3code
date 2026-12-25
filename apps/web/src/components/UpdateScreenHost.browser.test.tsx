import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { act, render, stubGlobal } from "../../test/render";
import { desktopUpdateStateAtom } from "../state/desktopUpdate";
import { updateStartedAtom, UpdateScreenHost } from "./UpdateScreenHost";

it.each([
  { downloadedVersion: null, started: false },
  { downloadedVersion: "0.0.31", started: true },
])("counts a desktop update as started at $downloadedVersion", async (row) => {
  using _bridge = stubGlobal("desktopBridge", {
    getUpdateState: async () => ({ downloadedVersion: row.downloadedVersion }),
    onUpdateState: () => () => {},
  });
  const registry = AtomRegistry.make();
  registry.mount(updateStartedAtom);
  await expect
    .poll(() => AsyncResult.getOrElse(registry.get(desktopUpdateStateAtom), () => null))
    .not.toBeNull();
  expect(registry.get(updateStartedAtom)).toBe(row.started);
  registry.dispose();
});

const screenCodeFetch = () =>
  performance.getEntriesByType("resource").find(({ name }) => /\/UpdateScreen\.tsx/.test(name));

it("fetches the update screen's code only once an update starts", async () => {
  // The test page's own modules may have filled the buffer, which would hide the fetch.
  performance.clearResourceTimings();
  const registry = AtomRegistry.make();
  expect(registry.get(updateStartedAtom)).toBe(false);
  const startedAtom = Atom.make(false);
  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <UpdateScreenHost startedAtom={startedAtom} />
    </RegistryContext.Provider>,
  );
  const started = performance.mark("update started");
  await act(() => registry.set(startedAtom, true));
  await expect.poll(screenCodeFetch).toBeDefined();
  // A fetch is listed only once it is done, so an early one shows by its start.
  expect(screenCodeFetch()!.startTime).toBeGreaterThanOrEqual(started.startTime);
});
