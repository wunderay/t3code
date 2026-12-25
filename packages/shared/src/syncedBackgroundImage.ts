import { SYNCED_BACKGROUND_IMAGE_MAX_BYTES } from "@t3tools/contracts/settings";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/]+={0,2})$/;

/** Names a synced background image by its content, so a device fetches it only when it changes. */
export function syncedBackgroundImageHash(image: string): string {
  return bytesToHex(sha256(utf8ToBytes(image)));
}

/** The bytes a base64 data URL decodes to, without decoding it. */
export function syncedBackgroundImageBytes(image: string): number {
  const data = image.slice(image.indexOf(",") + 1);
  return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

/** Why a host refuses an image a device sends, or null when it takes it. */
export function syncedBackgroundImageProblem(image: string): "too-large" | "not-an-image" | null {
  // Base64 holds 3 bytes in 4 characters; checked first so an oversized string is never scanned.
  if (image.length > (SYNCED_BACKGROUND_IMAGE_MAX_BYTES / 3) * 4 + 64) return "too-large";
  const data = IMAGE_DATA_URL.exec(image)?.[1];
  if (data === undefined || data.length % 4 !== 0) return "not-an-image";
  return syncedBackgroundImageBytes(image) > SYNCED_BACKGROUND_IMAGE_MAX_BYTES ? "too-large" : null;
}
