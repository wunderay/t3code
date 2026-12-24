import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { HIGHLIGHTS_LANGUAGE_IDS, HIGHLIGHTS_THEME_STYLES } from "../src/lib/highlights.generated";
import { computeHighlightsData } from "./generate-highlights.mts";

describe("generate highlights", () => {
  // Token and language IDs are the native build's ABI. Bumping
  // @pierre/highlights without regenerating would mislabel every token.
  it("matches the installed @pierre/highlights", async () => {
    const data = await computeHighlightsData();
    const nativeSource = NodeFS.readFileSync(
      NodePath.resolve(
        import.meta.dirname,
        "../modules/t3-highlights/Vendor/highlights/highlights.c",
      ),
      "utf8",
    );

    const stale = "Stale. Run WASM2C=<wabt 1.0.42>/bin/wasm2c vp run generate:highlights.";
    expect(HIGHLIGHTS_LANGUAGE_IDS, stale).toEqual(data.languageIds);
    expect(HIGHLIGHTS_THEME_STYLES, stale).toEqual(data.themeStyles);
    expect(nativeSource.slice(0, nativeSource.indexOf("\n")), stale).toContain(
      data.source.wasmSha256,
    );
  });

  it("gives apps/mobile-nitro and its Android view the same colors", () => {
    const nitro = NodePath.resolve(import.meta.dirname, "../../mobile-nitro");
    const read = (path: string) => NodeFS.readFileSync(path, "utf8");
    expect(read(NodePath.join(nitro, "src/lib/highlights.generated.ts"))).toBe(
      read(NodePath.resolve(import.meta.dirname, "../src/lib/highlights.generated.ts")),
    );
    const view = read(
      NodePath.join(
        nitro,
        "Modules/T3Markdown/android/src/main/java/com/margelo/nitro/app/t3markdown/HybridT3MarkdownView.kt",
      ),
    );
    for (const scheme of ["light", "dark"] as const) {
      const table = view.split(`PIERRE_${scheme.toUpperCase()}_COLORS = intArrayOf(`)[1]!;
      const colors = table.slice(0, table.indexOf("\n    )")).match(/(?<=0xFF)[0-9A-F]{6}/gu);
      expect(colors?.map((color) => `#${color.toLowerCase()}`)).toEqual(
        HIGHLIGHTS_THEME_STYLES[scheme].map(([color]) => color.toLowerCase()),
      );
    }
  });
});
