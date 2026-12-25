import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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

it("applies No sandbox to the chosen draft only and consumes it on first send", () => {
  const host = EnvironmentId.make("host");
  const first = ThreadId.make("first");
  const next = ThreadId.make("next");
  const saved = rememberIsolation(
    undefined,
    host,
    null,
    { disabled: true, network: "provider" },
    first,
  );
  expect(draftIsolation(saved, host, first)).toEqual({ disabled: true, network: "provider" });
  expect(draftIsolation(saved, host, next)).toEqual({ network: "provider" });
  expect(draftIsolation(saved, EnvironmentId.make("other"), first)).toBeUndefined();
  expect(
    draftIsolation(rememberIsolation(saved, host, null, {}, first), host, first),
  ).toBeUndefined();
  const sent = rememberNewThreads(saved, host, [first]);
  expect(draftIsolation(sent, host, first)).toEqual({ network: "provider" });
  expect(
    draftIsolation(rememberIsolation(sent, host, first, { disabled: true }), host, next),
  ).toEqual({ network: "provider" });
});

it("ignores an opt-out persisted as a machine default by an older client", () => {
  const host = EnvironmentId.make("host");
  const legacy = { [host]: { recent: [], choices: { disabled: true as const } } };
  expect(draftIsolation(legacy, host, ThreadId.make("fresh"))).toBeUndefined();
  expect(legacy[host]?.choices.disabled).toBe(true);
});
