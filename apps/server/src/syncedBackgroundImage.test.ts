import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  SYNCED_BACKGROUND_IMAGE_MAX_BYTES,
  type ServerSettings,
  SyncedBackgroundImageHash,
  type SyncedClientSetting,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { syncedBackgroundImageHash } from "@t3tools/shared/syncedBackgroundImage";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "./config.ts";
import {
  commitSyncedSettings,
  getSyncedBackgroundImage,
  putSyncedBackgroundImage,
} from "./syncedBackgroundImage.ts";

const layer = Layer.fresh(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3code-synced-background-test-" }),
);
const image = (base64: string) => `data:image/jpeg;base64,${base64}`;
let clock = 0;
const entry = (hash: string): Record<string, SyncedClientSetting> => ({
  backgroundImage: { value: { hash }, updatedAt: (clock += 1) },
});
const decodeHash = Schema.decodeOption(SyncedBackgroundImageHash);

/**
 * The host's settings, as the server keeps them. After `overlap`, the next commit writes them only
 * once an upload has read them, so an upload and a commit that are not serialized interleave.
 */
const makeHost = Effect.gen(function* () {
  const settings = yield* Ref.make<ServerSettings>(DEFAULT_SERVER_SETTINGS);
  const uploadRead = yield* Ref.make(yield* Deferred.make<void>());
  const signal = Effect.andThen(Ref.get(uploadRead), (read) => Deferred.succeed(read, undefined));
  yield* signal;
  const overlap = Effect.andThen(Deferred.make<void>(), (read) => Ref.set(uploadRead, read));
  const upload = (data: string) =>
    putSyncedBackgroundImage(
      image(data),
      Effect.tap(Ref.get(settings), () => signal),
    );
  const commit = (entries: Record<string, SyncedClientSetting>) =>
    commitSyncedSettings(
      entries,
      Ref.get(uploadRead).pipe(
        Effect.andThen(Deferred.await),
        Effect.andThen(
          Ref.update(settings, (current) =>
            applyServerSettingsPatch(current, { syncedClientSettings: entries }),
          ),
        ),
      ),
      Ref.get(settings),
    );
  const named = Effect.map(Ref.get(settings), (current) => {
    const value = current.syncedClientSettings.backgroundImage?.value as { hash: string };
    return value.hash;
  });
  return { upload, commit, named, overlap, settings };
});

it.layer(NodeServices.layer)("synced background image", (it) => {
  it.effect("hands an image out only by its hash, never a file outside its folder", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(path.join(config.stateDir, "secret"), "not for clients");
      const { hash } = yield* host.upload("AAAA");
      assert.equal(hash, syncedBackgroundImageHash(image("AAAA")));
      assert.deepEqual(yield* getSyncedBackgroundImage(hash), { image: image("AAAA") });

      for (const unsafe of ["../secret", `../${"a".repeat(61)}`, "G".repeat(64), "anything"]) {
        assert.isNull(yield* getSyncedBackgroundImage(unsafe));
        assert.isTrue(decodeHash(unsafe)._tag === "None");
      }
      assert.isTrue(decodeHash(hash)._tag === "Some");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps the synced image until settings naming the new one are committed", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const synced = yield* host.upload("AAAA");
      yield* host.commit(entry(synced.hash));

      // A device uploads a new image, then drops out before its settings write.
      const dropped = yield* host.upload("BBBB");
      assert.deepEqual(yield* getSyncedBackgroundImage(synced.hash), { image: image("AAAA") });

      // Another upload keeps the image the settings name and the newest, at most two.
      const next = yield* host.upload("CCCC");
      assert.isNull(yield* getSyncedBackgroundImage(dropped.hash));
      assert.isNotNull(yield* getSyncedBackgroundImage(synced.hash));

      // Settings may name only an image the host holds; once committed, the old one goes.
      const missing = yield* Effect.flip(host.commit(entry(dropped.hash)));
      assert.equal(missing.reason, "missing");
      assert.equal(yield* host.named, synced.hash);
      // Settings that leave the background alone keep the fresh upload for its own commit.
      yield* host.commit({ theme: { value: "dark", updatedAt: 1 } });
      assert.isNotNull(yield* getSyncedBackgroundImage(next.hash));
      yield* host.commit(entry(next.hash));
      assert.isNull(yield* getSyncedBackgroundImage(synced.hash));
      assert.deepEqual(yield* getSyncedBackgroundImage(next.hash), { image: image("CCCC") });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never removes the image the settings name while an upload and a commit overlap", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const synced = yield* host.upload("AAAA");
      yield* host.commit(entry(synced.hash));
      const next = yield* host.upload("BBBB");
      yield* host.overlap;
      // One device uploads while another commits the image it uploaded before. Whichever goes
      // first, the commit either names an image the host holds or is refused.
      yield* Effect.all([host.upload("CCCC"), Effect.exit(host.commit(entry(next.hash)))], {
        concurrency: "unbounded",
      });
      assert.isNotNull(yield* getSyncedBackgroundImage(yield* host.named));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves the image the settings name fetchable after every write, accepted or not", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const uploaded: Array<string> = [];
      // A fixed mix of uploads, commits of fresh and stale uploads, and commits without a background.
      for (let step = 0; step < 30; step += 1) {
        const pick = uploaded[(step * 7) % Math.max(uploaded.length, 1)];
        const write =
          step % 3 === 0 || pick === undefined
            ? Effect.asVoid(
                Effect.tap(host.upload(`A${String(step).padStart(3, "0")}`), ({ hash }) =>
                  Effect.sync(() => uploaded.push(hash)),
                ),
              )
            : step % 5 === 0
              ? host.commit({ theme: { value: `t${step}`, updatedAt: step } })
              : host.commit(entry(pick));
        yield* Effect.exit(write);
        const named = yield* Effect.map(
          Ref.get(host.settings),
          (current) => current.syncedClientSettings.backgroundImage,
        );
        if (named !== undefined) {
          assert.isNotNull(yield* getSyncedBackgroundImage((named.value as { hash: string }).hash));
        }
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("goes on removing old images when one cannot be removed", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A directory with something in it is not removed without `recursive`. Several, so that
      // one comes before the old image whatever order the folder lists in.
      const images = path.join(config.stateDir, "synced-background-images");
      for (const name of ["0", "8", "f", "stuck"]) {
        yield* fs.makeDirectory(path.join(images, name), { recursive: true });
        yield* fs.writeFileString(path.join(images, name, "file"), "");
      }
      const old = yield* host.upload("AAAA");
      const next = yield* host.upload("BBBB");
      yield* host.commit(entry(next.hash));
      assert.isNull(yield* getSyncedBackgroundImage(old.hash));
      assert.isTrue(yield* fs.exists(path.join(images, "stuck")));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses what is not an image or is over the cap", () =>
    Effect.gen(function* () {
      const host = yield* makeHost;
      const notImage = yield* Effect.flip(
        putSyncedBackgroundImage("data:text/plain;base64,AAAA", Effect.never),
      );
      assert.equal(notImage.reason, "not-an-image");
      // Base64 carries 3 bytes in every 4 characters.
      const atCap = "A".repeat(Math.floor(SYNCED_BACKGROUND_IMAGE_MAX_BYTES / 3) * 4);
      yield* host.upload(atCap);
      const tooLarge = yield* Effect.flip(host.upload(`${atCap}AAAA`));
      assert.equal(tooLarge.reason, "too-large");
    }).pipe(Effect.provide(layer)),
  );
});
