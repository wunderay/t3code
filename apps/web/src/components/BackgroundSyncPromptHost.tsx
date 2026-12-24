import { T, Var } from "gt-react";
import { useId, useState, useSyncExternalStore } from "react";

import {
  answerBackgroundSync,
  readBackgroundSyncPrompt,
  subscribeBackgroundSyncPrompt,
} from "../backgroundSyncPrompt";
import { DialogWindow } from "./DialogWindow";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";

function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

/** Asks before a background image goes to the hosts, or comes from another device. */
export function BackgroundSyncPromptHost() {
  const { question, open } = useSyncExternalStore(
    subscribeBackgroundSyncPrompt,
    readBackgroundSyncPrompt,
    readBackgroundSyncPrompt,
  );
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const checkboxId = useId();
  const answer = (accept: boolean) => {
    if (question === null) return;
    answerBackgroundSync(question.id, { accept, dontAskAgain });
    setDontAskAgain(false);
  };
  const size = question?.bytes == null ? null : megabytes(question.bytes);
  const upload = question?.kind === "upload";

  return (
    <DialogWindow open={open} onWindowClosed={() => answer(false)}>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) answer(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {upload ? (
                size === null ? (
                  <T>Sync this background to your other devices?</T>
                ) : (
                  <T>
                    Sync this background to your other devices? (<Var>{size}</Var> MB)
                  </T>
                )
              ) : size === null ? (
                <T>New background from another device. Download?</T>
              ) : (
                <T>
                  New background from another device (<Var>{size}</Var> MB). Download?
                </T>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {upload ? (
                <T>Your other devices ask before they download it.</T>
              ) : (
                <T>Until you download it, this device keeps its current background.</T>
              )}
            </AlertDialogDescription>
            <label htmlFor={checkboxId} className="flex items-center gap-2 pt-2 text-sm">
              <Checkbox
                id={checkboxId}
                checked={dontAskAgain}
                onCheckedChange={(checked) => setDontAskAgain(checked === true)}
              />
              <T>Don't ask again on this device</T>
            </label>
          </AlertDialogHeader>
          {/* New buttons for each question: a press begun on one cannot answer the next. */}
          <AlertDialogFooter key={question?.id}>
            <Button variant="outline" onClick={() => answer(false)}>
              {upload ? <T>Keep on this device</T> : <T>Not now</T>}
            </Button>
            <Button onClick={() => answer(true)}>{upload ? <T>Sync</T> : <T>Download</T>}</Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </DialogWindow>
  );
}
