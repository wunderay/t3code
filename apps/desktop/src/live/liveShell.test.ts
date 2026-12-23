import { assert, it } from "vite-plus/test";
import * as Context from "effect/Context";

import { kept } from "./kept.ts";
import { liveShell, loadShell, type LiveShellHost } from "./liveShell.ts";
import { declarations, serviceTypes } from "./serviceTypes.ts";

const INSTALLED: Record<string, Record<string, string>> = {
  shell: { "menu.ts": "1" },
  host: { "window.ts": "1", effect: "4.2.0" },
};

/** A desktop app whose shell code is the text of `shell.cjs`. */
function desktop(files = new Map<string, string>()) {
  const page = { approves: true, questions: 0, hashes: 0, whileAsked: () => {} };
  const shown: string[] = ["installed"];
  const write = (folder: string, parts: Record<string, Record<string, string>>) => {
    for (const [name, content] of Object.entries(parts)) {
      files.set(`${folder}/${name}.parts.json`, JSON.stringify(content));
    }
  };
  write("app", INSTALLED);
  const host = {
    live: "live",
    version: "1.0.0",
    installed: "app",
    read: async (path) => files.get(path),
    write: async (path, text) => void files.set(path, text),
    hash: async (build, file) => {
      page.hashes++;
      const code = files.get(`${build}/${file}`)!;
      return { hash: `hash-of-${code}`, code };
    },
    load: (code) => ({
      install: async () => {
        if (code === "broken") throw new Error("It is broken.");
        shown.push(code);
        return async () => void shown.splice(shown.indexOf(code), 1);
      },
    }),
    context: Context.empty() as LiveShellHost["context"],
  } satisfies LiveShellHost;
  const start = () => {
    const shell = liveShell();
    shell.open(host);
    return shell;
  };
  let shell = start();
  return {
    files,
    page,
    shows: () => shown.at(-1),
    shown,
    allow: (hash: string) => shell.allow(hash),
    status: () => shell.status(),
    settle: () => shell.settle(),
    /** As after a crash, or after `settle` for a normal quit. */
    restart: () => {
      shown.length = 1;
      shell = start();
    },
    build(code: string, changed: typeof INSTALLED = { shell: { "menu.ts": code } }) {
      const folder = `live/hash-of-${code}`;
      write(`${folder}/desktop`, { ...INSTALLED, ...changed });
      files.set(`${folder}/desktop/shell.cjs`, code);
      return `hash-of-${code}`;
    },
    runs(applied: string[], { starting = false, version = "1.0.0" } = {}) {
      files.set(
        "live/builds.json",
        JSON.stringify({ version, starting, applied: applied.map((hash) => ({ hash })) }),
      );
    },
    poll: () =>
      shell.poll(async () => {
        page.questions++;
        page.whileAsked();
        return page.approves;
      }),
  };
}

it("changes the desktop app with the build you allowed here, and goes back", async () => {
  const app = desktop();
  const a = app.build("a");
  const b = app.build("b");
  assert.isFalse(await app.poll());
  app.allow(a);
  app.runs([a], { starting: true });
  assert.isFalse(await app.poll());
  assert.equal(app.shows(), "installed");
  app.runs([a]);
  assert.isTrue(await app.poll());
  assert.equal(app.shows(), "a");
  assert.isFalse(await app.poll());

  app.allow(b);
  app.runs([a, b]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed", "b"]);
  // A rollback needs no answer: `a` was allowed before.
  app.runs([a]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed", "a"]);
  app.runs([]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed"]);
  assert.equal(app.page.questions, 0);
  // It counted for one change, so the next time asks.
  app.runs([app.build("c")]);
  await app.poll();
  assert.equal(app.page.questions, 1);
});

it("runs nothing that was not allowed in this window", async () => {
  const app = desktop();
  const hash = app.build("a");
  app.page.approves = false;
  app.runs([hash]);
  await app.poll();
  assert.equal(app.shows(), "installed");
  assert.equal(app.status().problem, "You did not allow the changed desktop app.");
  await app.poll();
  assert.equal(app.page.questions, 1);

  // Its files changed after you allowed it.
  app.restart();
  app.allow(hash);
  app.files.set(`live/${hash}/desktop/shell.cjs`, "other");
  await app.poll();
  assert.equal(app.shows(), "installed");
  assert.equal(app.status().problem, "The build's files have changed. Apply it again.");
  assert.equal(app.page.questions, 1);
});

it("does not run a build that was rolled back while the question was open", async () => {
  const app = desktop();
  app.runs([app.build("a")]);
  app.page.whileAsked = () => app.runs([]);
  await app.poll();
  assert.equal(app.shows(), "installed");
  await app.poll();
  assert.equal(app.shows(), "installed");

  // It still runs, though the server has started again since.
  const b = app.build("b");
  app.runs([b]);
  app.page.whileAsked = () => app.runs([b], { starting: true });
  await app.poll();
  assert.equal(app.shows(), "b");
});

it("leaves the desktop app alone when a build changes nothing it can replace", async () => {
  const app = desktop();
  const hash = app.build("a", { host: { ...INSTALLED.host, "window.ts": "2", "tray.ts": "1" } });
  app.runs([hash]);
  assert.isTrue(await app.poll());
  assert.equal(app.shows(), "installed");
  assert.deepEqual(app.status(), { problem: null, fixed: ["tray.ts", "window.ts"] });
  assert.equal(app.page.questions + app.page.hashes, 0);

  // A build of the server alone.
  app.runs(["hash-of-server"]);
  await app.poll();
  assert.deepEqual(app.status(), { problem: null, fixed: [] });
});

it("goes back to the installed handlers when new ones fail to start", async () => {
  const app = desktop();
  const a = app.build("a");
  const broken = app.build("broken");
  app.runs([a]);
  await app.poll();
  app.runs([a, broken]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed"]);
  assert.equal(app.status().problem, "It is broken.");

  const other = app.build("c", {
    shell: { "menu.ts": "c" },
    host: { ...INSTALLED.host, effect: "5.0.0" },
  });
  app.runs([a, other]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed"]);
  assert.include(app.status().problem, "Effect");
});

it("does not run handlers that need a service the installed app has not or has differently", async () => {
  const app = desktop();
  const a = app.build("a");
  app.runs([a]);
  await app.poll();
  const uses = "service @t3tools/desktop/Window";
  const own = "service @t3tools/desktop/OwnMenu";
  const other = app.build("b", {
    shell: { "menu.ts": "b", [uses]: "2", [own]: "2" },
    host: { ...INSTALLED.host, [uses]: "2", "window.ts": "2" },
  });
  app.runs([a, other]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed"]);
  assert.deepEqual(app.status(), {
    problem: "The build's menus and actions need parts that only an install brings: Window.",
    fixed: ["window.ts"],
  });

  // One that these handlers do not use is no reason.
  const fits = app.build("c", {
    shell: { "menu.ts": "c", [own]: "2" },
    host: { ...INSTALLED.host, [uses]: "2" },
  });
  app.runs([a, fits]);
  await app.poll();
  assert.deepEqual(app.shown, ["installed", "c"]);
});

it("tells services apart by their type, not by the code behind it", () => {
  const source = (type: string, code: string) =>
    `export class Window extends Context.Service<\n  Window,\n  ${type}\n>()("app/Window") {}\n${code}`;
  const type = "{ readonly open: Effect.Effect<void> }";
  const none = declarations([]);
  const [[key, of] = []] = serviceTypes(source(type, "one"), none);
  assert.equal(key, "app/Window");
  assert.include(of, type);
  assert.deepEqual(serviceTypes(source(type, "two"), none), [["app/Window", of!]]);
  assert.notEqual(serviceTypes(source("{}", "one"), none)[0]![1], of);

  // What the type names counts too, wherever it stands: here a contract and its schema.
  const using = (field: string, comment = "") =>
    serviceTypes(
      source("{ readonly state: Effect.Effect<State> }", ""),
      declarations([
        `${comment}export interface State {\n  readonly at: Place;\n}\n\nexport const other = ${comment.length};\n`,
        `export type Place = string;\nexport const PlaceSchema = Schema.Struct({ ${field} });\n`,
      ]),
    )[0]![1];
  assert.notEqual(using("since: Schema.String"), using(""));
  assert.equal(using("", "/** Says\n * so. */\n"), using(""));
});

it("refuses a build that remembers something in another form", () => {
  const first = kept("test", 1, () => ["value"]);
  assert.strictEqual(
    kept("test", 1, () => []),
    first,
  );
  assert.throws(() => kept("test", 2, () => []), 'remembers "test" in another form');
});

it("starts with the build you allowed before, unless the app stopped while it changed", async () => {
  const app = desktop();
  const hash = app.build("a");
  app.allow(hash);
  app.runs([hash]);
  await app.poll();
  await app.settle();
  app.restart();
  await app.poll();
  assert.equal(app.shows(), "a");
  assert.equal(app.page.questions, 0);

  app.restart();
  await app.poll();
  assert.equal(app.shows(), "installed");
  assert.include(app.status().problem, "T3 Code stopped");

  // An update of the installed app leaves the build out.
  app.restart();
  app.runs([hash], { version: "0.9.0" });
  await app.poll();
  assert.equal(app.shows(), "installed");
});

it("runs a bundle as if it lay beside the installed one", () => {
  const { found, folder } = loadShell(import.meta.dirname)(
    "module.exports = { folder: __dirname, found: typeof require('effect/Effect').gen };",
  ) as unknown as { readonly folder: string; readonly found: string };
  assert.equal(folder, import.meta.dirname);
  assert.equal(found, "function");
});
