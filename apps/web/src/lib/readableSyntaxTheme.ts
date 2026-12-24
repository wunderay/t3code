import { getResolvedOrResolveTheme, registerCustomTheme, type DiffsTheme } from "@pierre/diffs";
import { readableSyntaxColor } from "@t3tools/shared/readableSyntax";

/** pierre-light with every syntax color darkened until it reads on every light code surface. */
export const READABLE_LIGHT_THEME_NAME = "t3-light";
/** pierre-dark with its dim syntax colors, comments and punctuation first, lightened the same way. */
export const READABLE_DARK_THEME_NAME = "t3-dark";

type ZedTheme = NonNullable<DiffsTheme["zed"]>;

function withReadableSyntax(theme: ZedTheme, name: string, dark: boolean): ZedTheme {
  const syntax = Object.fromEntries(
    Object.entries(theme.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      typeof style === "string"
        ? readableSyntaxColor(style, dark)
        : style.color
          ? { ...style, color: readableSyntaxColor(style.color, dark) }
          : style,
    ]),
  );
  return { ...theme, name, style: { ...theme.style, syntax } };
}

// Themes resolve on the main thread and reach the diff workers already resolved.
for (const [name, source] of [
  [READABLE_LIGHT_THEME_NAME, "pierre-light"],
  [READABLE_DARK_THEME_NAME, "pierre-dark"],
] as const) {
  registerCustomTheme(
    name,
    async () => {
      const base = await getResolvedOrResolveTheme(source, "highlights");
      if (!base.zed) throw new Error(`${source} has no Highlights palette`);
      return withReadableSyntax(base.zed, name, source === "pierre-dark");
    },
    "zed",
  );
}
