import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { rowBars, skeletonBars } from "./loadingBars";

const mobileRoot = NodePath.resolve(__dirname, "../../..");
const babel: {
  transformFileSync: (file: string, options: Record<string, unknown>) => unknown;
} = NodeModule.createRequire(NodePath.join(mobileRoot, "package.json"))("@babel/core");

// React Native does not load here, so this reads which views each skeleton can create.
it("draws a skeleton in one host view, not one per bar", () => {
  const views: Record<string, string[]> = {};
  const imports: string[] = [];
  const readOut: string[] = [];
  babel.transformFileSync(NodePath.join(__dirname, "Loading.tsx"), {
    configFile: false,
    babelrc: false,
    code: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [
      {
        visitor: {
          ImportDeclaration: (path: any) => void imports.push(path.node.source.value),
          JSXOpeningElement: (path: any) => {
            const owner = path.findParent((parent: any) =>
              parent.parentPath?.isExportDeclaration(),
            );
            const name = owner?.node.id?.name;
            (views[name] ??= []).push(path.get("name").toString());
            const props = path.get("attributes").map(String);
            if (
              props.some((prop: string) => /^accessibilityLabel=\{(props\.)?label\}$/.test(prop)) &&
              props.some((prop: string) => /^accessibilityState=.*busy: true/s.test(prop))
            ) {
              readOut.push(name);
            }
          },
        },
      },
    ],
  });

  expect(views).toEqual({
    SkeletonRows: ["NativeView"],
    // The second is the prompt bubble, whose round ends a background cannot paint.
    MessagesSkeleton: ["NativeView", "NativeView"],
    LoadingLine: ["Text"],
  });
  // Each says what is loading and that it is, once.
  expect(readOut).toEqual(["SkeletonRows", "MessagesSkeleton", "LoadingLine"]);
  expect(imports).not.toContain("react-native-reanimated");
});

it("repeats a row's bars down the view, from the side the text starts on", () => {
  const bars = rowBars(60, true, true);
  const style = skeletonBars("#111", 60, bars, false);
  expect(style.backgroundImage).toHaveLength(3);
  // React Native drops a gradient whose stops are "12px", which would leave the wait blank.
  expect(style.backgroundImage).toMatchObject([
    { colorStops: [{}, { positions: ["25%", "45%"] }, {}] },
    { colorStops: [{}, { positions: ["60%", "75%"] }, {}] },
    { colorStops: [{}, { positions: ["32.5%", "67.5%"] }, {}] },
  ]);
  expect(style.backgroundSize).toEqual([
    { x: "60%", y: 60 },
    { x: "40%", y: 60 },
    { x: 21, y: 60 },
  ]);
  expect(style.backgroundRepeat).toEqual([{ x: "no-repeat", y: "repeat" }]);
  expect(style.backgroundPosition).toEqual([32, 32, 0].map((left) => ({ top: 0, left })));
  expect(skeletonBars("#111", 60, bars, true).backgroundPosition).toEqual(
    [32, 32, 0].map((right) => ({ top: 0, right })),
  );
});
