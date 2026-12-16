import { expect, it } from "vite-plus/test";
import { downloadForkUpdate, forkUpdate } from "./fork-android";

const apk = {
  name: "T3-Code-0.1.1607.apk",
  state: "uploaded",
  size: 123,
  browser_download_url: "https://example.invalid/untrusted.apk",
};
const release = { tag_name: "v0.1.1607", draft: false, prerelease: false, assets: [apk] };
it("requests only a compatible newer APK and lets Android handle the transfer", async () => {
  const queued: string[] = [];
  const request: typeof fetch = async (url, options) => {
    expect(url).toBe("https://api.github.com/repos/wunderay/t3code/releases/latest");
    expect(options?.credentials).toBe("omit");
    return new Response(JSON.stringify(release));
  };
  const enqueue = async (version: string, abi: string) => {
    queued.push(version + " " + abi);
  };
  expect(await downloadForkUpdate("0.1.1606", "arm64-v8a", request, enqueue)).toBe("queued");
  expect(await downloadForkUpdate("0.1.1607", "arm64-v8a", request, enqueue)).toBe("current");
  expect(await downloadForkUpdate("0.1.1608", "arm64-v8a", request, enqueue)).toBe("current");
  expect(await downloadForkUpdate("0.1.1606", "x86_64", request, enqueue)).toBe("pending");
  expect(queued).toEqual(["0.1.1607 arm64-v8a"]);
});
it("waits for the signed phone asset even if desktop or emulator has already shipped", () => {
  const emulator = { ...apk, name: "T3-Code-0.1.1607-x86_64.apk" };
  const candidate = { ...release, assets: [emulator, { ...apk, state: "starter" }] };
  expect(forkUpdate(candidate, "0.1.1606", "arm64-v8a").state).toBe("pending");
  expect(forkUpdate(candidate, "0.1.1606", "x86_64").state).toBe("available");
  for (const invalid of [{ prerelease: true }, { draft: true }, { tag_name: "v0.1.1607/other" }]) {
    expect(() => forkUpdate({ ...release, ...invalid }, "0.1.1606", "arm64-v8a")).toThrow();
  }
});
it("does not queue an update after a failed check", async () => {
  let queued = false;
  await expect(
    downloadForkUpdate(
      "0.1.1606",
      "arm64-v8a",
      async () => new Response(null, { status: 403 }),
      async () => {
        queued = true;
      },
    ),
  ).rejects.toThrow();
  expect(queued).toBe(false);
});
