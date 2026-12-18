import { assert, it } from "@effect/vitest";
import { idleUpdatePoll } from "./idleUpdatePoll.ts";
import * as Channels from "./ipc/channels.ts";

const downloadedState = {
  enabled: true,
  status: "downloaded",
  downloadedVersion: "1.2.3",
  errorContext: "install",
  canRetry: true,
};

function harness(options: {
  state: object;
  approve?: boolean;
  focusAfterApproval?: boolean;
  failFirstInstall?: boolean;
}) {
  const actions: string[] = [];
  const clock = { time: 100, focused: false };
  const poll = idleUpdatePoll(
    async (channel, version) => {
      if (channel === Channels.UPDATE_GET_STATE_CHANNEL) return options.state;
      if (channel === "t3:idle-update") {
        if (options.focusAfterApproval) clock.focused = true;
        return (options.approve ?? true) && !!version;
      }
      actions.push(channel === Channels.UPDATE_INSTALL_CHANNEL ? "install " + version : channel);
      if (options.failFirstInstall && actions.length === 1) throw Error("Installer busy");
      return { completed: true };
    },
    () => clock.focused,
    () => clock.time,
  );
  return { actions, clock, poll };
}

it("retries an idle install of a downloaded release after a transient failure", async () => {
  const { actions, clock, poll } = harness({ state: downloadedState, failFirstInstall: true });
  await Promise.all([poll(), poll()]);
  await poll();
  assert.deepEqual(actions, ["install 1.2.3"]);
  clock.time = 300101;
  await poll();
  assert.deepEqual(actions, ["install 1.2.3", "install 1.2.3"]);
});

it("never downloads an available release in the background", async () => {
  const { actions, poll } = harness({ state: { enabled: true, status: "available" } });
  await poll();
  assert.deepEqual(actions, []);
});

it("does not install when the desktop refuses idle approval", async () => {
  const { actions, poll } = harness({ state: downloadedState, approve: false });
  await poll();
  assert.deepEqual(actions, []);
});

it("does not install when the window gains focus during approval", async () => {
  const { actions, poll } = harness({ state: downloadedState, focusAfterApproval: true });
  await poll();
  assert.deepEqual(actions, []);
});
