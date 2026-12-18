import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";
import "~/index.css";

it("shows managed usage beside native Codex limits without opening the info menu", async () => {
  const checkedAt = "2026-09-03T12:00:00.000Z";
  const native: ServerProvider = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 20 }],
    },
  };
  const managed: ServerProvider = {
    ...native,
    instanceId: ProviderInstanceId.make("work"),
    displayName: "Work",
    auth: { status: "authenticated", subscriptionSharing: true },
    usageLimits: {
      checkedAt,
      windows: [],
      externalUsage: {
        label: "ChatGPT usage",
        url: CHATGPT_USAGE_URL,
        recordedTokensLast7Days: 234,
      },
    },
  };
  const presentations = new Map([
    [
      EnvironmentId.make("local"),
      {
        entry: { target: { label: "Laptop" } },
        serverConfig: { providers: [native, managed] },
      },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
  );
  await expect.element(screen.getByText("Work on Laptop")).toBeVisible();
  await expect.element(screen.getByText(/234 tokens recorded/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Manage usage" })).toBeVisible();
});
