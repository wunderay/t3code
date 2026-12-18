import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { PersonalizationSettings } from "./PersonalizationSettings";
import { PersonalizationPicker } from "../chat/PersonalizationPicker";
import { personalize, readPreferences, scopeKey } from "../../lib/personalization";

it("edits a speaking style live and disables it without losing the profile", async () => {
  const key = "t3code:personalization:v1";
  localStorage.removeItem(key);
  try {
    await using screen = await render(
      <>
        <PersonalizationPicker environment="local" thread="a" driver="codex" />
        <PersonalizationSettings />
      </>,
      { router: "/settings/personalization" },
    );
    const toggle = screen.getByRole("switch", { name: "Use personalization" });
    await toggle.click();
    await screen.getByRole("button", { name: "New profile" }).click();
    await screen.getByLabelText("Profile name").fill("Mentor");
    await screen.getByLabelText("How should the agent speak?").fill("Give short, warm answers.");
    await screen.getByRole("textbox", { name: "Shared instructions" }).fill("Use English.");
    await screen.getByLabelText("Extra instructions for this provider").fill("Use analogies.");
    const message = (thread: string) =>
      personalize(
        { text: "Help", context: undefined },
        readPreferences(),
        "codex",
        scopeKey("local", thread),
      );
    expect(JSON.stringify(message("a").context)).toContain("Give short, warm answers.");
    const shared = screen.getByRole("switch", { name: "Shared instructions" });
    await shared.click();
    expect(JSON.stringify(message("a").context)).not.toContain("Use English.");
    expect(JSON.stringify(message("a").context)).toContain("Give short, warm answers.");
    await shared.click();
    expect(JSON.stringify(message("a").context)).toContain("Use English.");
    await screen.getByRole("combobox", { name: "Thread personality" }).click();
    await page.getByRole("option", { name: "Off", exact: true }).click();
    expect(message("a").context).toBeUndefined();
    expect(message("b").context).toBeDefined();
    await toggle.click();
    expect(message("b").context).toBeUndefined();
    expect(readPreferences().profiles[0]?.name).toBe("Mentor");
    await toggle.click();
    expect(message("a").context).toBeUndefined();
    expect(JSON.stringify(message("b").context)).toContain("Use analogies.");
  } finally {
    localStorage.removeItem(key);
  }
});
