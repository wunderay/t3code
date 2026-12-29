import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Persistent mode verifies an ordinary answer and pauses without confirmation",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const project = await t3.project("example");
    const thread = await t3.thread({ project, title: "Check the build", messages: ["Start"] });
    await t3.open(thread);
    const toggle = screen.getByRole("button", "Persistent mode", { exact: true });
    await toggle.waitFor();
    await app.screenshot("before-enabling");
    await browser.keyboard.press("Control+k");
    const palette = screen.getByRole("dialog", "Command palette");
    await palette.getByRole("combobox").fill("> Toggle persistent mode");
    await palette.getByText("Toggle persistent mode", { exact: true }).tap();
    await screen.getByRole("button", { name: "Persistent mode", pressed: true }).waitFor();
    const composer = screen.getByTestId("composer-editor");
    await composer.fill("Check the build and report any issues.");
    await app.screenshot("persistent-draft");
    await composer.press("Enter");
    // Replay answers in prose without a progress report. T3 must not continue indefinitely.
    const resume = screen.getByRole("button", "Resume", { exact: true });
    try {
      await resume.waitFor();
      await t3.open(thread);
      await expect(resume).toBeVisible();
      await expect(screen.getByText("Turn 2", { exact: false }).first()).toBeVisible();
      await browser.setViewport({ width: 390, height: 844 });
      await expect(resume).toBeVisible();
      await app.screenshot("persistent-narrow");
      await browser.setViewport({ width: 1280, height: 800 });
    } finally {
      await app.screenshot("persistent-paused");
    }
    await resume.tap();
    await screen.getByText("Persistent mode · Resume", { exact: true }).first().waitFor();
    await toggle.tap();
    await screen.getByRole("button", { name: "Persistent mode", pressed: false }).waitFor();
    await expect(resume).not.toBeVisible();
  },
);
