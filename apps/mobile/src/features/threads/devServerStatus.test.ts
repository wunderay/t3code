import { mSource } from "gt-react-native";
import { expect, it } from "vite-plus/test";

import { devServerStatusLabel } from "./devServerStatus";

it("labels the thread's dev servers only while no agent task runs", () => {
  const one = [{ port: 5173 }];
  const two = [{ port: 5173 }, { port: 3000 }];
  expect(devServerStatusLabel(one, false, mSource)).toBe("Running · localhost:5173");
  expect(devServerStatusLabel(two, false, mSource)).toBe("Running 2 dev servers");
  expect(devServerStatusLabel(two, true, mSource)).toBeNull();
  expect(devServerStatusLabel([], false, mSource)).toBeNull();
});
