import "../../index.css";
import { expect, it } from "vite-plus/test";
import { userEvent, commands } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import {
  applyBackgroundImageLayer,
  BACKGROUND_IMAGE_STORAGE_KEY,
  backgroundImageTheme,
  getBackgroundImage,
  invalidateBackgroundImage,
  saveBackgroundImage,
  removeBackgroundImage,
} from "../../backgroundImage";
import { BackgroundImageRow } from "./BackgroundImageRow";

it("previews a local picture, saves its framing and discards further edits", async () => {
  await using screen = await render(<BackgroundImageRow appearance="dark" />);
  const canvas = document.createElement("canvas");
  canvas.width = 500;
  canvas.height = 120;
  const context = canvas.getContext("2d")!;
  const gradient = context.createLinearGradient(0, 0, 500, 120);
  gradient.addColorStop(0, "#12578f");
  gradient.addColorStop(1, "#eb9432");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 500, 120);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
  const file = new File([blob], "photo.png", { type: "image/png" });
  const upload = () => userEvent.upload(screen.getByLabelText("Background image file"), file);
  await upload();
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Apply" })).toBeVisible();
  await saveBackgroundImage(file);
  await expect.element(screen.getByRole("button", { name: "Customize" })).toBeVisible();
  removeBackgroundImage();
  await expect.element(screen.getByRole("button", { name: "Choose image" })).toBeVisible();
  await upload();
  await click("Fit");
  await click("Soft");
  await click("Mirror");
  const preview = screen.getByText("New thread");
  await userEvent.hover(preview);
  await commands.pointerDown();
  try {
    await userEvent.hover(preview, { position: { x: 2, y: 1 }, force: true });
  } finally {
    await commands.pointerUp();
  }
  await expect.element(screen.getByRole("button", { name: "Reset Vertical" })).toBeVisible();
  expect(getBackgroundImage()).toBeNull();
  await click("Apply");
  invalidateBackgroundImage();
  expect(getBackgroundImage()?.options).toMatchObject({
    layout: "contain",
    blur: 12,
    mirrored: true,
  });
  const saved = getBackgroundImage()!;
  applyBackgroundImageLayer(
    document.documentElement,
    backgroundImageTheme(saved.palette, "dark", saved.options),
  );
  const painted = getComputedStyle(document.documentElement, "::before");
  expect(painted.backgroundImage).toContain("blob:");
  expect(painted.opacity).toBe("0.8");
  expect(painted.filter).toContain("blur(12px)");
  expect(getBackgroundImage()?.options?.y).toBeLessThan(50);
  await click("Customize");
  await click("Reset all");
  await click("Cancel");
  expect(getBackgroundImage()?.options?.blur).toBe(12);
  await click("Customize");
  await click("Reset all");
  // Another tab wrote before its storage event reached this editor.
  const newer = JSON.stringify({ ...getBackgroundImage(), options: { blur: 7 } });
  localStorage.setItem(BACKGROUND_IMAGE_STORAGE_KEY, newer);
  await click("Apply");
  expect(localStorage.getItem(BACKGROUND_IMAGE_STORAGE_KEY)).toBe(newer);
  expect(getBackgroundImage()?.options?.blur).toBe(7);
  await click("Remove");
  applyBackgroundImageLayer(document.documentElement, null);
  expect(getBackgroundImage()).toBeNull();
});
