import {
  syncedBackgroundImageBytes,
  syncedBackgroundImageHash,
} from "@t3tools/shared/syncedBackgroundImage";
import { Directory, File, Paths } from "expo-file-system";
import { type M, msg } from "gt-react-native";

import {
  BACKGROUND_DATA_URL_PREFIX,
  backgroundImageData,
  MAX_BACKGROUND_DATA_URL_LENGTH,
  type MobileBackground,
} from "./backgroundImage";

// Sizes and quality the web client stores, so a phone's image fits there too.
const RENDERS = [
  [1920, 0.85],
  [1280, 0.75],
] as const;

const directory = () => new Directory(Paths.document, "background-image");
const fileFor = (hash: string) => new File(directory(), `${hash}.jpg`);

/** Where the chat reads the background with this hash from. */
export function backgroundImageUri(hash: string): string {
  return fileFor(hash).uri;
}

export function hasBackgroundImage(hash: string): boolean {
  return fileFor(hash).exists;
}

/** This phone's image for a hash as the data URL hosts take, or null when it has none. */
export async function readBackgroundImage(hash: string): Promise<string | null> {
  const file = fileFor(hash);
  if (!file.exists) return null;
  try {
    return BACKGROUND_DATA_URL_PREFIX + (await file.base64());
  } catch {
    return null;
  }
}

/** Keeps one image only; an older one is never shown again. */
function removeOtherImages(hash: string): void {
  for (const entry of directory().list()) {
    if (entry.name !== `${hash}.jpg`) entry.delete();
  }
}

/** Frees the space of a background the person removed. */
export function removeBackgroundImages(): void {
  try {
    const folder = directory();
    if (folder.exists) folder.delete();
  } catch {}
}

/** Stores an image another device sent; false when it is not a JPEG data URL. */
export async function writeBackgroundImage(hash: string, image: string): Promise<boolean> {
  const data = backgroundImageData(image);
  if (data === null) return false;
  const folder = directory();
  if (!folder.exists) folder.create({ intermediates: true });
  await fileFor(hash).write(data, { encoding: "base64" });
  removeOtherImages(hash);
  return true;
}

/** Picks a photo and stores it as the web client would; null when the person cancels. */
export async function pickBackgroundImage(
  m: M,
): Promise<{ readonly background: MobileBackground } | { readonly error: string } | null> {
  let asset: { readonly uri: string } | undefined;
  try {
    const picker = await import("expo-image-picker");
    const result = await picker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      base64: false,
      quality: 1,
      shouldDownloadFromNetwork: true,
    });
    if (result.canceled) return null;
    asset = result.assets[0];
  } catch {
    return { error: m(msg("Could not open the photo library.")) };
  }
  if (asset === undefined) return null;
  const { ImageManipulator, SaveFormat } = await import("expo-image-manipulator");
  try {
    const source = await ImageManipulator.manipulate(asset.uri).renderAsync();
    try {
      for (const [edge, compress] of RENDERS) {
        const scale = Math.min(1, edge / Math.max(source.width, source.height));
        const context = ImageManipulator.manipulate(source);
        if (scale < 1) {
          context.resize({
            width: Math.max(1, Math.round(source.width * scale)),
            height: Math.max(1, Math.round(source.height * scale)),
          });
        }
        const rendered = await context.renderAsync();
        const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress });
        rendered.release();
        const file = new File(saved.uri);
        const image = BACKGROUND_DATA_URL_PREFIX + (await file.base64());
        if (image.length > MAX_BACKGROUND_DATA_URL_LENGTH) {
          file.delete();
          continue;
        }
        const hash = syncedBackgroundImageHash(image);
        const folder = directory();
        if (!folder.exists) folder.create({ intermediates: true });
        if (hasBackgroundImage(hash)) file.delete();
        else await file.move(fileFor(hash));
        removeOtherImages(hash);
        return {
          background: {
            hash,
            bytes: syncedBackgroundImageBytes(image),
            ratio: source.width / source.height,
          },
        };
      }
      return { error: m(msg("That image is too detailed to store.")) };
    } finally {
      source.release();
    }
  } catch {
    return { error: m(msg("Could not read that image.")) };
  }
}
