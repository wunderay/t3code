import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import {
  projectComposerContextForProvider,
  splitPersonalizationReferences,
} from "@t3tools/shared/composerContextReferences";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { defaults, personalize, learn, scopeKey, type Preferences } from "./personalization";

const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
const key = scopeKey("local", "a");
const prefs: Preferences = {
  ...defaults,
  enabled: true,
  instructions: "Use French",
  memory: "Call me Sam",
  profiles: [
    { id: "a", name: "Tutor", speech: "Speak slowly" },
    { id: "b", name: "Friend", speech: "Use slang" },
  ],
  profile: "a",
  providers: { codex: { instructions: "No emojis", profile: "b" } },
};
const message = { text: "Explain this", context: undefined };
function render(p: Preferences, driver = "codex", thread = key) {
  const { text, context } = personalize(message, p, driver, thread);
  const decoded = decodeContext(JSON.parse(JSON.stringify(context)));
  return projectComposerContextForProvider({ text, records: decoded.records });
}
it("delivers speech and matching preferences through the server's context projection", () => {
  const output = render(prefs);
  for (const phrase of ["Explain this", "Use French", "Use slang", "No emojis", "Call me Sam"])
    expect(output).toContain(phrase);
  expect(output).not.toContain("Speak slowly");
  expect(render(prefs, "claude")).not.toContain("No emojis");
  const local = { ...prefs, threads: { [key]: "a" } };
  expect(render(local)).toContain("Speak slowly");
  expect(render(local, "codex", scopeKey("remote", "a"))).toContain("Use slang");
});
it("respects the master, provider and thread switches and preserves commands", () => {
  for (const settings of [
    defaults,
    { ...prefs, enabled: false },
    { ...prefs, threads: { [key]: "off" } },
    { ...prefs, providers: { codex: { profile: "off", instructions: "hidden" } } },
  ])
    expect(personalize(message, settings, "codex", key)).toEqual(message);
  const paused = render({ ...prefs, sharedEnabled: false });
  expect(paused).not.toContain("Use French");
  expect(paused).toContain("Use slang");
  const cmd = { ...message, text: "/compact" };
  expect(personalize(cmd, prefs, "codex", key)).toEqual(cmd);
});
it("learns only explicit requests when permitted and never stores them twice", () => {
  const text = "Remember that I prefer short answers.";
  expect(learn(prefs, text, "codex", key)).toEqual(prefs);
  const on = { ...prefs, learning: true };
  expect(learn(on, "please ignore this", "codex", key)).toEqual(on);
  const saved = learn(on, text, "codex", key);
  expect(saved.memory).toBe("Call me Sam\nI prefer short answers.");
  expect(learn(saved, text, "codex", key)).toEqual(saved);
  const off = { ...on, threads: { [key]: "off" } };
  expect(learn(off, text, "codex", key)).toEqual(off);
});
it("hides the sent reference from people and can put it back", () => {
  for (const text of ["**Explain** this\n\n[file](t3-context://v1/file/a)", "two\n\n\nlines\n"]) {
    const sent = personalize({ text, context: undefined }, prefs, "codex", key);
    const split = splitPersonalizationReferences(sent.text);
    expect(split.text).toBe(text);
    expect(split.text + split.hidden).toBe(sent.text);
    expect(resolveUserMessagePresentation({ role: "user", text: sent.text }).text).toBe(text);
  }
  for (const text of [
    "[x](t3-context://v1/personalization/a)",
    "```\n[x](t3-context://v1/personalization/personalization_1)\n```",
  ])
    expect(splitPersonalizationReferences(text)).toEqual({ text, hidden: "" });
});
