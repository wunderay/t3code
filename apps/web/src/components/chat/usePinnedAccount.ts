import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useAtom } from "@effect/atom-react";
import { useEffect } from "react";

import { pinnedAccountAtom } from "./chatViewSend";

/**
 * The account the user picked for a thread. The pick ends once the thread, having reached that
 * account, moves on, such as at a usage limit: the next message must not go back.
 */
export function usePinnedAccount(routeKey: string, threadAccount: ProviderInstanceId | undefined) {
  const [pin, setPin] = useAtom(pinnedAccountAtom(routeKey));
  const reached =
    pin !== null && threadAccount === pin.account && pin.threadAccount !== pin.account;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows where the server runs the thread: a send does not tell, as a queued message moves it later.
  useEffect(() => {
    if (reached) setPin({ account: pin.account, threadAccount: pin.account });
  }, [reached, pin, setPin]);
  return [
    pin && (threadAccount === pin.threadAccount || threadAccount === pin.account)
      ? pin.account
      : null,
    (account: ProviderInstanceId | null) => setPin(account && { account, threadAccount }),
  ] as const;
}
