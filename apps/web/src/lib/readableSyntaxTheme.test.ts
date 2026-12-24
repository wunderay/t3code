import { getResolvedOrResolveTheme } from "@pierre/diffs";
import { readableSyntaxColor } from "@t3tools/shared/readableSyntax";
import { expect, it } from "vite-plus/test";

import { READABLE_DARK_THEME_NAME, READABLE_LIGHT_THEME_NAME } from "./readableSyntaxTheme";

it.each([
  [READABLE_LIGHT_THEME_NAME, "pierre-light", false],
  [READABLE_DARK_THEME_NAME, "pierre-dark", true],
] as const)("registers %s as a readable %s", async (name, source, dark) => {
  const [theme, base] = await Promise.all(
    [name, source].map((id) => getResolvedOrResolveTheme(id, "highlights")),
  );
  const comment = (resolved: typeof theme) => {
    const style = resolved!.zed!.style.syntax!.comment!;
    return typeof style === "string" ? style : style.color!;
  };
  expect(comment(theme)).not.toBe(comment(base));
  expect(comment(theme)).toBe(readableSyntaxColor(comment(base), dark));
});
