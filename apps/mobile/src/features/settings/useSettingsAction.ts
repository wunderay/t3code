import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

export const settingsActionOptions = { reportFailure: false, reportDefect: false };

export function useSettingsAction(initialError: string | null = null) {
  const gt = useGT();
  const messages = useMessages();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  async function run<A>(
    command: () => Promise<AtomCommandResult<A, unknown>>,
    failed?: (cause: unknown) => void,
  ) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(null);
    const result = await command().finally(() => {
      lock.current = false;
      setPending(false);
    });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      failed?.(cause);
      setError(
        cause instanceof Error
          ? (errorDisplayMessage(cause, messages) ?? cause.message)
          : gt`The environment request failed.`,
      );
    }
  }
  return { pending, error, setError, run };
}
