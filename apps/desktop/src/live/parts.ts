/**
 * The parts of the main process that a live build can change while the app runs. The rest of the app
 * uses them through this file alone: vite.config.ts takes what lies behind it for changeable.
 */
import * as Layer from "effect/Layer";

import * as DesktopCliCommand from "../app/DesktopCliCommand.ts";
import * as LinuxBrowserSecret from "../preview/BrowserImport/LinuxBrowserSecret.ts";
import * as BrowserImport from "../preview/BrowserImport/BrowserImport.ts";
import { installDesktopIpcHandlers } from "../ipc/DesktopIpcHandlers.ts";
import * as AppleSpeech from "../speech/AppleSpeech.ts";
import * as DesktopApplicationMenu from "../window/DesktopApplicationMenu.ts";

export { DesktopApplicationMenu, DesktopCliCommand, installDesktopIpcHandlers };

export const layerAppleSpeech = AppleSpeech.layer;
export const layerBrowserImport = BrowserImport.layer.pipe(Layer.provide(LinuxBrowserSecret.layer));
export const layerApplicationMenu = DesktopApplicationMenu.layer;
export const layerCliCommand = DesktopCliCommand.layer.pipe(
  Layer.provide(
    Layer.succeed(
      DesktopCliCommand.WindowsUserPathStore,
      DesktopCliCommand.makeWindowsUserPathStore(() => import("koffi")),
    ),
  ),
);
