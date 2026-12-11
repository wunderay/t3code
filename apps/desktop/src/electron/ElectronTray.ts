import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

export interface ElectronTrayInput {
  readonly iconPath: string | null;
  readonly tooltip: string;
  readonly openLabel: string;
  readonly quitLabel: string;
  readonly onOpen: () => void;
  readonly onQuit: () => void;
}

export class ElectronTray extends Context.Service<
  ElectronTray,
  {
    readonly show: (input: ElectronTrayInput) => Effect.Effect<void>;
    readonly hide: Effect.Effect<void>;
  }
>()("@t3tools/desktop/electron/ElectronTray") {}

export const layer = Layer.effect(
  ElectronTray,
  Effect.gen(function* () {
    let tray: Electron.Tray | undefined;
    const hide = Effect.sync(() => {
      tray?.destroy();
      tray = undefined;
    });
    yield* Effect.addFinalizer(() => hide);
    return ElectronTray.of({
      show: Effect.fn("ElectronTray.show")(function (input) {
        return Effect.sync(() => {
          if (tray !== undefined) return;
          tray = new Electron.Tray(
            input.iconPath === null
              ? Electron.nativeImage.createEmpty()
              : Electron.nativeImage.createFromPath(input.iconPath),
          );
          tray.setToolTip(input.tooltip);
          tray.setContextMenu(
            Electron.Menu.buildFromTemplate([
              { label: input.openLabel, click: input.onOpen },
              { type: "separator" },
              { label: input.quitLabel, click: input.onQuit },
            ]),
          );
          tray.on("click", input.onOpen);
        });
      }),
      hide,
    });
  }),
);
