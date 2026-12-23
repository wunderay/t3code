import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as NodeEvents from "node:events";
import { hashClientBuild, liveClient, reloadPage, type LiveClientPage } from "./liveClient.ts";

const PAGE = '<script type="module" src="/assets/main.js"></script>';

function desktop(files = new Map<string, string>()) {
  const page = {
    approves: true,
    ready: true,
    starts: true,
    shown: "bundled",
    questions: 0,
    refusals: 0,
    reloads: 0,
    hashes: 0,
    // Tells builds with the same files apart, unlike the real one.
    hashesNames: true,
    overridden: false,
    failWrites: false,
    // A page with unsaved work cancels the reload.
    keepsPage: false,
    load: async () => {},
  };
  const client = liveClient();
  const folder = {
    root: "clients",
    read: async (path: string) => files.get(path),
    write: async (path: string, text: string) => {
      if (page.failWrites) throw Error("disk full");
      files.set(path, text);
    },
    hash: async (directory: string) => {
      page.hashes++;
      return [...files]
        .filter(([path]) => path.startsWith(`${directory}/`))
        .map(([path, text]) => `${page.hashesNames ? path : path.slice(directory.length)}=${text}`)
        .join();
    },
    overridden: () => page.overridden,
  };
  const reload = async () => {
    if (page.keepsPage) return false;
    await page.load();
    page.reloads++;
    page.shown = client.directory() ?? "bundled";
    return true;
  };
  return {
    client,
    files,
    page,
    open: () => client.open(folder),
    restore: () => client.restore(reload),
    install(build: string) {
      files.set(`clients/${build}/index.html`, PAGE);
      files.set(`clients/${build}/assets/main.js`, "entry");
      files.set("clients/current", build);
    },
    poll: (answers?: Partial<LiveClientPage>) =>
      client.poll({
        approve: async () => {
          page.questions++;
          return page.approves;
        },
        ready: async () => page.ready,
        started: async () => page.starts,
        reload,
        refused: () => {
          page.refusals++;
        },
        ...answers,
      }),
  };
}

/** Runs `during` while the page `act` asked for still loads. */
async function whileLoading(
  page: ReturnType<typeof desktop>["page"],
  act: () => Promise<void>,
  during: () => Promise<void>,
) {
  const gate = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  page.load = () => {
    asked.resolve();
    return gate.promise;
  };
  const acting = act();
  await asked.promise;
  page.load = async () => {};
  await during();
  gate.resolve();
  await acting;
}

it("switches complete builds once, waits for the page and supports rollback", async () => {
  const { client, files, page, open, poll } = desktop();
  await open();
  files.set("clients/current", "../invalid");
  await poll();
  assert.equal(page.reloads, 0);
  files.set("clients/current", "build-1");
  files.set("clients/build-1/index.html", PAGE);
  await poll();
  assert.equal(page.reloads, 0);
  files.set("clients/build-1/assets/main.js", "entry");
  page.ready = false;
  await poll();
  assert.equal(page.reloads, 0);
  page.ready = true;
  await Promise.all([poll(), poll()]);
  assert.equal(client.directory(), "clients/build-1");
  assert.equal(page.reloads, 1);
  await poll();
  // One question per build, however long the page made it wait.
  assert.equal(page.questions, 1);
  files.set("clients/current", "bundled");
  await poll();
  assert.isUndefined(client.directory());
  assert.equal(page.reloads, 2);
  assert.equal(page.questions, 1);
});

it("keeps the running client when the user declines a build", async () => {
  const { files, install, open, page, poll } = desktop();
  await open();
  install("build-1");
  page.approves = false;
  await poll();
  await poll();
  assert.equal(page.questions, 1);
  assert.equal(page.reloads, 0);
  assert.equal(files.get("clients/current"), "bundled");
});

/** What `install` puts in a build, as the fake `hash` reads it. */
const INSTALLED = `/index.html=${PAGE},/assets/main.js=entry`;

it("does not ask about a client allowed in the app's own page, once and for its files only", async () => {
  const { client, files, page, open, poll, install } = desktop();
  page.hashesNames = false;
  await open();
  client.allow(INSTALLED);
  install("build-1");
  files.set("clients/build-1/assets/main.js", "changed");
  page.approves = false;
  await poll();
  assert.deepEqual([page.shown, page.questions], ["bundled", 1]);
  install("build-2");
  await poll();
  assert.deepEqual([page.shown, page.questions], ["clients/build-2", 1]);

  // It never draws the app, so it is taken back. The click was for that swap.
  page.starts = false;
  for (let polls = 0; polls < 3; polls++) await poll();
  assert.equal(page.shown, "bundled");
  install("build-3");
  await poll();
  assert.deepEqual([page.shown, page.questions], ["bundled", 2]);
});

it("asks again when a restore came between the click and the client", async () => {
  const { client, page, open, poll, install, restore } = desktop();
  page.hashesNames = false;
  await open();
  client.allow(INSTALLED);
  await restore();
  install("build-1");
  await poll();
  assert.equal(page.questions, 1);
});

it("takes back a build that never draws the app and returns to the last good one", async () => {
  const { files, install, open, page, poll } = desktop();
  await open();
  install("good");
  await poll();
  await poll();
  install("broken");
  page.starts = false;
  await poll();
  assert.equal(page.shown, "clients/broken");
  for (let polls = 0; polls < 3; polls++) await poll();
  assert.equal(page.shown, "clients/good");
  assert.equal(page.refusals, 1);
  assert.equal(files.get("clients/current"), "good");
  await poll();
  assert.equal(page.reloads, 3);

  // The next launch opens with the build that worked, without asking or reloading.
  const relaunched = desktop(files);
  await relaunched.open();
  assert.equal(relaunched.client.directory(), "clients/good");

  // The yes went with the build that did not start.
  relaunched.install("broken");
  await relaunched.poll();
  assert.equal(relaunched.page.questions, 1);
});

it("does not open with a build that never proved itself", async () => {
  const { files, install, open, poll } = desktop();
  await open();
  install("build-1");
  await poll();
  const relaunched = desktop(files);
  await relaunched.open();
  assert.isUndefined(relaunched.client.directory());
});

it("does not retry a broken build when its refusal cannot be saved", async () => {
  const { install, open, page, poll } = desktop();
  await open();
  install("broken");
  await poll();
  page.starts = false;
  page.failWrites = true;
  for (let polls = 0; polls < 2; polls++) await poll();
  const failure = await poll().then(
    () => undefined,
    (error: Error) => error.message,
  );
  assert.equal(failure, "disk full");
  assert.equal(page.shown, "bundled");
  await poll();
  assert.equal(page.reloads, 2);
});

it("restores the bundled client on request", async () => {
  const { files, install, open, page, poll, restore } = desktop();
  await restore();
  await open();
  await restore();
  assert.equal(page.reloads, 0);
  install("build-1");
  await poll();
  await poll();
  await restore();
  assert.equal(page.shown, "bundled");
  assert.equal(files.get("clients/current"), "bundled");
  await poll();
  assert.equal(page.reloads, 2);
});

it("does not bring a waiting build back after a restore", async () => {
  const { files, install, open, page, poll, restore } = desktop();
  await open();
  install("build-1");
  await poll();
  await poll();
  install("build-2");
  page.ready = false;
  await poll();
  assert.equal(page.questions, 2);
  await restore();
  page.ready = true;
  await poll();
  assert.equal(page.shown, "bundled");
  assert.equal(files.get("clients/current"), "bundled");

  // Handing the same files over again needs another yes.
  const relaunched = desktop(files);
  await relaunched.open();
  relaunched.install("build-2");
  await relaunched.poll();
  assert.equal(relaunched.page.questions, 1);
});

it("keeps a restored build away when that cannot be saved", async () => {
  const { install, open, page, poll, restore } = desktop();
  await open();
  install("build-1");
  await poll();
  await poll();
  page.failWrites = true;
  const failure = await restore().then(
    () => undefined,
    (error: Error) => error.message,
  );
  assert.equal(failure, "disk full");
  page.failWrites = false;
  await poll();
  assert.equal(page.shown, "bundled");
  assert.equal(page.questions, 1);
});

it("does not swap a build back in while a restore still loads", async () => {
  const { install, open, page, poll, restore } = desktop();
  await open();
  install("build-1");
  await poll();
  await poll();
  await whileLoading(page, restore, () => poll());
  assert.equal(page.shown, "bundled");
  assert.equal(page.reloads, 2);
});

it("still takes a broken build back after its page refused a restore", async () => {
  const { install, open, page, poll, restore } = desktop();
  await open();
  install("broken");
  await poll();
  page.starts = false;
  page.ready = false;
  page.keepsPage = true;
  await restore();
  assert.equal(page.shown, "clients/broken");
  page.keepsPage = false;
  for (let polls = 0; polls < 3; polls++) await poll();
  assert.equal(page.shown, "bundled");
});

it("restores the bundled client once a page with unsaved work lets go", async () => {
  const { client, install, open, page, poll, restore } = desktop();
  await open();
  install("build-1");
  await poll();
  await poll();
  page.keepsPage = true;
  await restore();
  assert.equal(client.directory(), "clients/build-1");
  page.keepsPage = false;
  await poll();
  assert.equal(page.shown, "bundled");
  assert.isUndefined(client.directory());
});

it("lets a restore overtake a swap that still loads", async () => {
  const { client, install, open, restore } = desktop();
  await open();
  install("build-1");
  let finishLoading = (_loaded: boolean) => {};
  const reloading = new Promise<void>((started) => {
    void client
      .poll({
        approve: async () => true,
        ready: async () => true,
        started: async () => true,
        reload: () => {
          started();
          return new Promise((resolve) => (finishLoading = resolve));
        },
        refused: () => {},
      })
      .catch(() => {});
  });
  await reloading;
  await restore();
  finishLoading(false);
  await Promise.resolve();
  assert.isUndefined(client.directory());
});

it("puts no restored client on trial for the build it overtook", async () => {
  const { install, open, page, poll, restore } = desktop();
  await open();
  install("build-1");
  await whileLoading(page, () => poll(), restore);
  page.starts = false;
  for (let polls = 0; polls < 3; polls++) await poll();
  assert.equal(page.shown, "bundled");
  assert.equal(page.refusals, 0);
});

it("stays on the bundled client when a restore overtakes the end of a trial", async () => {
  const { install, open, page, poll, restore } = desktop();
  await open();
  install("good");
  await poll();
  await poll();
  install("broken");
  await poll();
  page.starts = false;
  for (let polls = 0; polls < 2; polls++) await poll();
  await poll({
    started: async () => {
      await restore();
      return false;
    },
  });
  assert.equal(page.shown, "bundled");
});

it("reports no broken build when a restore overtakes taking it back", async () => {
  const { install, open, page, poll, restore } = desktop();
  await open();
  install("broken");
  await poll();
  page.starts = false;
  for (let polls = 0; polls < 2; polls++) await poll();
  await whileLoading(page, () => poll(), restore);
  assert.equal(page.shown, "bundled");
  assert.equal(page.refusals, 0);
});

it("keeps serving the page that a reload did not replace", async () => {
  const { client, files, install, open, page, poll } = desktop();
  await open();
  install("build-1");
  page.keepsPage = true;
  await poll();
  await poll();
  assert.isUndefined(client.directory());
  const relaunched = desktop(files);
  await relaunched.open();
  assert.isUndefined(relaunched.client.directory());

  page.keepsPage = false;
  await poll();
  assert.equal(page.shown, "clients/build-1");
  assert.equal(page.questions, 1);
});

it("asks a broken build to leave again when its page stays", async () => {
  const { client, install, open, page, poll } = desktop();
  await open();
  install("broken");
  await poll();
  page.starts = false;
  page.keepsPage = true;
  for (let polls = 0; polls < 4; polls++) await poll();
  assert.equal(client.directory(), "clients/broken");
  assert.equal(page.refusals, 0);
  page.keepsPage = false;
  await poll();
  assert.equal(page.shown, "bundled");
  assert.equal(page.refusals, 1);
});

it("reads a build once while it waits for the page", async () => {
  const { install, open, page, poll } = desktop();
  await open();
  install("build-1");
  page.ready = false;
  await poll();
  const { hashes } = page;
  for (let polls = 0; polls < 3; polls++) await poll();
  assert.equal(page.hashes, hashes);
});

it("drops a build that was replaced while it asked", async () => {
  const { files, install, open, page, poll } = desktop();
  await open();
  install("build-1");
  await poll({
    approve: async () => {
      files.set("clients/current", "bundled");
      return true;
    },
  });
  assert.equal(page.reloads, 0);
});

it("waits while work outside the page would be lost", async () => {
  const { client, install, open, page, poll } = desktop();
  let busy = true;
  client.holdWhile(() => busy);
  await open();
  install("build-1");
  await poll();
  await poll();
  assert.equal(page.reloads, 0);
  busy = false;
  await poll();
  assert.equal(page.reloads, 1);
});

it("asks about files that changed since the yes", async () => {
  const { files, install, open, page, poll } = desktop();
  await open();
  install("build-1");
  // Nothing inside a build can answer for the user.
  files.set("clients/build-1/proven", "build-1");
  await poll();
  await poll();
  assert.equal(page.questions, 1);

  files.set("clients/build-1/assets/lazy.js", "changed");
  const relaunched = desktop(files);
  await relaunched.open();
  assert.isUndefined(relaunched.client.directory());
  await relaunched.poll();
  assert.equal(relaunched.page.questions, 1);
});

it("does not take a yes for files that changed while it asked", async () => {
  const { client, files, install, open, page, poll } = desktop();
  await open();
  install("build-1");
  await client.poll({
    approve: async () => {
      files.set("clients/build-1/assets/main.js", "changed");
      return true;
    },
    ready: async () => true,
    started: async () => true,
    reload: async () => true,
    refused: () => {},
  });
  assert.isUndefined(client.directory());
  await poll();
  assert.equal(page.questions, 1);
});

it.each(["{", '{"approved":"all"}'])("asks when its record reads %s", async (record) => {
  const { files, install, open, page, poll } = desktop();
  files.set("clients.json", record);
  await open();
  install("build-1");
  await poll();
  assert.equal(page.questions, 1);
});

it("opens with the last build that worked while a newer one waits", async () => {
  const { files, install, open, page, poll } = desktop();
  await open();
  install("good");
  await poll();
  await poll();
  install("newer");
  page.ready = false;
  await poll();

  const relaunched = desktop(files);
  await relaunched.open();
  assert.equal(relaunched.client.directory(), "clients/good");
  files.set("clients/newer/assets/main.js", "changed");
  relaunched.page.approves = false;
  await relaunched.poll();
  assert.equal(relaunched.page.questions, 1);
  assert.equal(relaunched.client.directory(), "clients/good");
  assert.equal(files.get("clients/current"), "good");
});

it("opens with the bundled client once it was chosen", async () => {
  const { files, install, open, poll } = desktop();
  await open();
  install("build-1");
  await poll();
  await poll();
  files.set("clients/current", "bundled");
  await poll();
  install("build-2");
  const relaunched = desktop(files);
  await relaunched.open();
  assert.isUndefined(relaunched.client.directory());
});

it.each([false, true])(
  "does not reopen a build that was left while the app was closed, record unsaved: %s",
  async (failWrites) => {
    const { files, install, open, poll } = desktop();
    await open();
    install("left");
    await poll();
    await poll();
    files.set("clients/current", "bundled");
    const relaunched = desktop(files);
    relaunched.page.failWrites = failWrites;
    await relaunched.open();
    assert.isUndefined(relaunched.client.directory());
    relaunched.install("newer");
    if (failWrites) {
      // The next answer saves the record again, without the build that was left.
      relaunched.page.failWrites = false;
      relaunched.page.ready = false;
      await relaunched.poll();
    }
    const again = desktop(files);
    await again.open();
    assert.isUndefined(again.client.directory());
  },
);

it("writes nothing on a restore when no build was ever handed over", async () => {
  const { files, open, restore } = desktop();
  await open();
  await restore();
  assert.equal(files.size, 0);
});

it("leaves a custom frontend alone", async () => {
  const { install, open, page, poll } = desktop();
  await open();
  install("build-1");
  page.overridden = true;
  await poll();
  assert.equal(page.questions + page.reloads, 0);
});

it("stays on the running client when the reload fails", async () => {
  const { client, install, open } = desktop();
  await open();
  install("build-1");
  const failure = await client
    .poll({
      approve: async () => true,
      ready: async () => true,
      started: async () => true,
      reload: async () => {
        throw Error("window closed");
      },
      refused: () => {},
    })
    .catch((error: Error) => error.message);
  assert.equal(failure, "window closed");
  assert.isUndefined(client.directory());
});

it.layer(NodeServices.layer)("hashClientBuild", (it) => {
  it.effect("covers every file of a build and follows no links out of it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const build = path.join(root, "build");
      yield* fs.makeDirectory(path.join(build, "assets"), { recursive: true });
      yield* fs.writeFileString(path.join(build, "index.html"), PAGE);
      yield* fs.writeFileString(path.join(build, "assets/lazy.js"), "lazy");
      const before = yield* hashClientBuild(build);
      assert.isDefined(before);
      yield* fs.copy(build, path.join(root, "copy"));
      assert.equal(yield* hashClientBuild(path.join(root, "copy")), before);
      yield* fs.writeFileString(path.join(build, "assets/lazy.js"), "evil");
      assert.notEqual(yield* hashClientBuild(build), before);
      yield* fs.symlink(path.join(root, "copy"), path.join(build, "linked"));
      assert.isUndefined(yield* hashClientBuild(build));
      assert.isUndefined(yield* hashClientBuild(path.join(root, "missing")));
    }),
  );
});

function fakePage(onReload: (events: NodeEvents.EventEmitter) => void) {
  const events = new NodeEvents.EventEmitter();
  const seen = { crashes: 0, destroyed: false };
  const page = Object.assign(events, {
    reloadIgnoringCache: () => onReload(events),
    isDestroyed: () => seen.destroyed,
    forcefullyCrashRenderer: () => void seen.crashes++,
  });
  return { seen, events, page: page as unknown as Parameters<typeof reloadPage>[0] };
}

it.effect.each([
  ["did-navigate", true],
  ["will-prevent-unload", false],
] as const)("reports a reload that ends in %s", ([event, loaded]) =>
  Effect.gen(function* () {
    const { events, page, seen } = fakePage((contents) => contents.emit(event));
    assert.equal(yield* reloadPage(page), loaded);
    assert.equal(seen.crashes, 0);
    assert.deepEqual(events.eventNames(), []);
  }),
);

it.effect.each([false, true])("ends a page that never answers, closed: %s", (closed) =>
  Effect.gen(function* () {
    const { events, page, seen } = fakePage(() => {});
    const reload = yield* Effect.forkChild(reloadPage(page));
    yield* Effect.yieldNow;
    seen.destroyed = closed;
    yield* TestClock.adjust("10 seconds");
    assert.isTrue(yield* Fiber.join(reload));
    assert.equal(seen.crashes, closed ? 0 : 1);
    assert.deepEqual(events.eventNames(), []);
  }),
);
