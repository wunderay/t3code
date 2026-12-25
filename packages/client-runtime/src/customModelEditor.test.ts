import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  definitionFromDraft,
  draftFromDefinition,
  settleCustomModel,
  withChoice,
  withOptionPreset,
  type CustomModelDraft,
} from "./customModelEditor.ts";

const draft = (overrides: Partial<CustomModelDraft>): CustomModelDraft => ({
  slug: "my-model",
  name: "",
  descriptors: [],
  ...overrides,
});

describe("custom model editor", () => {
  it("round-trips a definition through the draft, marking the current value as default", () => {
    const definition = definitionFromDraft(
      draft({
        name: " My Model ",
        descriptors: [
          {
            key: "a",
            type: "select",
            id: "reasoningEffort",
            label: "Reasoning",
            choices: [
              { key: "a1", id: "low", label: "Low", isDefault: false },
              { key: "a2", id: "high", label: "", isDefault: true },
            ],
          },
          { key: "b", type: "boolean", id: "fastMode", label: "Fast Mode", choices: [] },
        ],
      }),
    );

    expect(definition).toEqual({
      slug: "my-model",
      name: "My Model",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "high", isDefault: true },
            ],
            currentValue: "high",
          },
          { id: "fastMode", label: "Fast Mode", type: "boolean" },
        ],
      },
    });

    const reopened = draftFromDefinition(definition);
    expect(reopened.name).toBe("My Model");
    expect(reopened.descriptors.map((descriptor) => descriptor.id)).toEqual([
      "reasoningEffort",
      "fastMode",
    ]);
    expect(reopened.descriptors[0]!.choices.map((choice) => choice.isDefault)).toEqual([
      false,
      true,
    ]);
  });

  it("keeps editing the model a lost reply had added", () => {
    const sent = definitionFromDraft(draft({}));
    const settle = (next: CustomModelDraft, stored = [sent]) =>
      settleCustomModel({ kind: "add" }, next, [], stored, sent, mSource);
    const option = { key: "a", type: "select", id: "", label: "", choices: [] } as const;

    expect(settle(draft({}))).toEqual({ kind: "saved" });
    expect(settle(draft({ descriptors: [option] }))).toMatchObject({ field: "options" });
    expect(settle(draft({ name: "Renamed" }))).toMatchObject({
      kind: "write",
      customModels: [{ slug: "my-model", name: "Renamed" }],
    });
    // Someone else's model of that name is still a duplicate.
    expect(settle(draft({}), [{ ...sent, name: "Theirs" }])).toMatchObject({ field: "slug" });
  });

  it("keeps one default choice per option", () => {
    const choices = [
      { key: "c1", id: "low", label: "", isDefault: true },
      { key: "c2", id: "high", label: "", isDefault: false },
    ];
    const start = draft({
      descriptors: [
        { key: "a", type: "select", id: "effort", label: "Effort", choices },
        { key: "b", type: "select", id: "speed", label: "Speed", choices },
      ],
    });

    const next = withChoice(start, "a", "c2", { isDefault: true });

    expect(next.descriptors[0]!.choices.map((choice) => choice.isDefault)).toEqual([false, true]);
    expect(next.descriptors[1]!.choices).toBe(choices);
    expect(withChoice(start, "a", "c2", { label: "High" }).descriptors[0]!.choices).toEqual([
      choices[0],
      { ...choices[1], label: "High" },
    ]);
  });

  it("replaces an option's label, type and choices with a chosen preset's", () => {
    const start = draft({
      descriptors: [
        {
          key: "a",
          type: "boolean",
          id: "",
          label: "Old",
          choices: [],
          currentBooleanValue: true,
          description: "old",
        },
      ],
    });

    const [option] = withOptionPreset(start, "a", {
      id: "serviceTier",
      label: "Speed",
      type: "select",
      choices: [{ id: "fast", label: "Fast", isDefault: true }],
    }).descriptors;

    expect(option).toMatchObject({ key: "a", id: "serviceTier", label: "Speed", type: "select" });
    expect(option!.choices.map(({ id, label, isDefault }) => ({ id, label, isDefault }))).toEqual([
      { id: "fast", label: "Fast", isDefault: true },
    ]);
    expect(option!.currentBooleanValue).toBeUndefined();
    expect(option!.description).toBeUndefined();
  });
});
