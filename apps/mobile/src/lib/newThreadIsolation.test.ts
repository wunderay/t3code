import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import { rememberIsolation, draftIsolation, rememberNewThreads } from "./newThreadIsolation";
it("keeps isolation choices local to a machine and the last ten threads, counting parallel models", () => {
  const a = EnvironmentId.make("a"),
    b = EnvironmentId.make("b");
  const ids = Array.from({ length: 12 }, (_, i) => ThreadId.make("thread-" + i));
  const stored = rememberNewThreads(
    rememberNewThreads(undefined, a, ids.slice(0, 9)),
    a,
    ids.slice(9),
  );
  const choices = { network: "provider", readableFolders: ["/work/my folder"] } as const;
  expect(draftIsolation(rememberIsolation(stored, a, ids[8]!, choices), a)).toBeUndefined();
  const saved = rememberIsolation(stored, a, ids[10]!, choices);
  expect(draftIsolation(saved, a)).toEqual(choices);
  expect(draftIsolation(saved, b)).toBeUndefined();
  expect(draftIsolation(rememberIsolation(saved, a, null, {}), a)).toBeUndefined();
});
