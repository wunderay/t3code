import { assert, it } from "@effect/vitest";
import { liveClient } from "./liveClient.ts";

it("switches complete builds once, defers foreground reloads and supports rollback", async () => {
  const client = liveClient();
  let marker = "../invalid";
  let allowed = true;
  const files = new Map<string, string>();
  let reloads = 0;
  const poll = () =>
    client.poll(
      "clients",
      async (path) => {
        if (path === "clients/current") return marker;
        return files.get(path);
      },
      () => allowed,
      () => {
        reloads++;
      },
    );
  await poll();
  assert.equal(reloads, 0);
  marker = "build-1";
  files.set("clients/build-1/index.html", '<script type="module" src="/assets/main.js"></script>');
  await poll();
  assert.equal(reloads, 0);
  files.set("clients/build-1/assets/main.js", "entry");
  allowed = false;
  await poll();
  assert.equal(reloads, 0);
  allowed = true;
  await Promise.all([poll(), poll()]);
  assert.equal(client.directory(), "clients/build-1");
  assert.equal(reloads, 1);
  marker = "bundled";
  await poll();
  assert.isUndefined(client.directory());
  assert.equal(reloads, 2);
});
