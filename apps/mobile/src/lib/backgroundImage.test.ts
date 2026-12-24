import { describe, expect, it } from "vite-plus/test";

import {
  backgroundImageData,
  backgroundMegabytes,
  backgroundRendering,
  isMobileBackground,
  withBackgroundOption,
} from "./backgroundImage";

const hash = "f".repeat(64);

describe("backgroundRendering", () => {
  it("shows an image with no options as the web client's defaults", () => {
    expect(backgroundRendering({ hash, bytes: 1 })).toEqual({
      contentFit: "cover",
      contentPosition: { left: "50%", top: "50%" },
      opacity: 1,
      blurRadius: 0,
      transform: [],
      tint: null,
    });
  });

  it("frames, fades, blurs, tints, zooms and mirrors as the web client set it", () => {
    expect(
      backgroundRendering({
        hash,
        bytes: 1,
        options: {
          layout: "stretch",
          x: 20,
          y: 70,
          opacity: 40,
          blur: 8,
          zoom: 150,
          mirrored: true,
          tint: 25,
          tintColor: "#112233",
          brightness: 50,
        },
      }),
    ).toEqual({
      contentFit: "fill",
      contentPosition: { left: "80%", top: "70%" },
      opacity: 0.4,
      blurRadius: 8,
      transform: [{ scale: 1.5 }, { scaleX: -1 }],
      tint: { color: "#112233", opacity: 0.25 },
    });
  });

  it("shows tiling as cover and falls back from values it cannot use", () => {
    expect(
      backgroundRendering({
        hash,
        bytes: 1,
        options: { layout: "tile", x: 140, opacity: 2.5, blur: "much", tint: 10, tintColor: "red" },
      }),
    ).toMatchObject({
      contentFit: "cover",
      contentPosition: { left: "50%", top: "50%" },
      opacity: 1,
      blurRadius: 0,
      tint: { color: "#5274c9", opacity: 0.1 },
    });
  });
});

describe("background values", () => {
  it("accepts the web client's synced background and nothing it cannot show", () => {
    expect(isMobileBackground({ hash, bytes: 3, palette: {}, ratio: 1.5, options: {} })).toBe(true);
    expect(isMobileBackground({ hash: "abc", bytes: 3 })).toBe(false);
    expect(isMobileBackground({ hash, bytes: "3" })).toBe(false);
    expect(isMobileBackground({ hash, bytes: 3, ratio: 0 })).toBe(false);
    expect(isMobileBackground({ hash, bytes: 3, options: "cover" })).toBe(false);
    expect(isMobileBackground(null)).toBe(false);
  });

  it("changes one option and keeps those set on other devices", () => {
    expect(
      withBackgroundOption({ hash, bytes: 1, options: { brightness: 80, x: 10 } }, "x", 30),
    ).toEqual({ hash, bytes: 1, options: { brightness: 80, x: 30 } });
    expect(withBackgroundOption({ hash, bytes: 1 }, "layout", "contain").options).toEqual({
      layout: "contain",
    });
  });

  it("reads only JPEG data URLs", () => {
    expect(backgroundImageData("data:image/jpeg;base64,AAAA")).toBe("AAAA");
    expect(backgroundImageData("data:image/png;base64,AAAA")).toBeNull();
    expect(backgroundImageData("data:image/jpeg;base64,AAA")).toBeNull();
    expect(backgroundImageData("data:image/jpeg;base64,AA*A")).toBeNull();
  });

  it("gives sizes in megabytes as the web prompt does", () => {
    expect(backgroundMegabytes(1_572_864)).toBe("1.5");
    expect(backgroundMegabytes(3)).toBe("0");
  });
});
