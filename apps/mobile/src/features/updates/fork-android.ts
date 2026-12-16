import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";

const decodeRelease = Schema.decodeUnknownSync(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    prerelease: Schema.Boolean,
    assets: Schema.Array(
      Schema.Struct({ name: Schema.String, state: Schema.String, size: Schema.Number }),
    ),
  }),
);

export type ForkAbi = "arm64-v8a" | "x86_64";
export function forkUpdate(release: unknown, installed: string, abi: ForkAbi) {
  const parsed = decodeRelease(release);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(parsed.tag_name)?.[1];
  if (!version || parsed.draft || parsed.prerelease || !/^\d+\.\d+\.\d+$/.test(installed))
    throw new Error("Invalid release");
  if (compareSemverVersions(version, installed) <= 0) return { state: "current" } as const;
  const name = `T3-Code-${version}${abi === "x86_64" ? "-x86_64" : ""}.apk`;
  // The signed phone build can finish after the desktop release goes live.
  if (!parsed.assets.some((a) => a.name === name && a.state === "uploaded" && a.size > 0))
    return { state: "pending" } as const;
  return { state: "available", version } as const;
}

async function enqueueUpdate(version: string, abi: ForkAbi) {
  const { requireNativeModule } = await import("expo");
  const downloads = requireNativeModule<{
    downloadForkUpdate(version: string, abi: ForkAbi): Promise<void>;
  }>("T3NativeControls");
  await downloads.downloadForkUpdate(version, abi);
}

export async function downloadForkUpdate(
  installed: string,
  abi: ForkAbi,
  request = fetch,
  enqueue = enqueueUpdate,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await request("https://api.github.com/repos/wunderay/t3code/releases/latest", {
      signal: controller.signal,
      credentials: "omit",
      headers: { Accept: "application/vnd.github+json", "Cache-Control": "no-cache" },
    });
    if (!response.ok) throw new Error("Release check failed");
    const offer = forkUpdate(await response.json(), installed, abi);
    if (offer.state !== "available") return offer.state;
    await enqueue(offer.version, abi);
    return "queued";
  } finally {
    clearTimeout(timeout);
  }
}
