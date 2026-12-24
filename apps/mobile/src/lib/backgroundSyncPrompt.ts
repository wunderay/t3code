import type { ImageSyncAnswer } from "@t3tools/client-runtime/state/settings-sync";
import { type M, msg } from "gt-react-native";

import { backgroundMegabytes } from "./backgroundImage";

/**
 * The question asked before a background moves, in the web client's words, with the answer
 * each button gives. Android shows three buttons at most, so "don't ask again" goes with
 * agreeing; keeping backgrounds on this device for good is the Background switch under Sync.
 */
export function backgroundSyncQuestion(kind: "upload" | "download", bytes: number | null, m: M) {
  const size = bytes === null ? null : backgroundMegabytes(bytes);
  const upload = kind === "upload";
  const answer = (accept: boolean, dontAskAgain: boolean): ImageSyncAnswer => ({
    accept,
    dontAskAgain,
  });
  return {
    title: upload
      ? size === null
        ? m(msg("Sync this background to your other devices?"))
        : m(msg`Sync this background to your other devices? (${{ size }} MB)`)
      : size === null
        ? m(msg("New background from another device. Download?"))
        : m(msg`New background from another device (${{ size }} MB). Download?`),
    message: upload
      ? m(msg("Your other devices ask before they download it."))
      : m(msg("Until you download it, this device keeps its current background.")),
    buttons: [
      {
        text: upload ? m(msg("Keep on this device")) : m(msg("Not now")),
        cancel: true,
        answer: answer(false, false),
      },
      {
        text: upload ? m(msg("Always sync")) : m(msg("Always download")),
        cancel: false,
        answer: answer(true, true),
      },
      {
        text: upload ? m(msg("Sync")) : m(msg("Download")),
        cancel: false,
        answer: answer(true, false),
      },
    ],
    /** A dismissed question counts as not now. */
    dismissed: answer(false, false),
  };
}
