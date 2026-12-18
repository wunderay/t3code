import { randomUUID } from "~/lib/utils";
import { useRef, useState } from "react";
import { useGT } from "gt-react";
import { limit, usePersonalization, type Preferences } from "../../lib/personalization";
import { StylePicker } from "../chat/PersonalizationPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Switch } from "../ui/switch";
import { providerClients } from "./providerDriverMeta";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

function Notes({
  label,
  value,
  change,
  placeholder,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="grid gap-2 text-sm">
      <span className="font-medium">{label}</span>
      <Textarea
        aria-label={label}
        rows={3}
        value={value}
        maxLength={limit}
        placeholder={placeholder}
        onChange={(e) => change(e.currentTarget.value)}
      />
    </label>
  );
}

export function PersonalizationSettings() {
  const gt = useGT();
  const [p, set] = usePersonalization();
  const [driver, pickDriver] = useState("codex");
  const [editing, edit] = useState<string>();
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const profile = p.profiles.find((item) => item.id === (editing ?? p.profile)) ?? p.profiles[0];
  const provider = p.providers[driver] ?? { instructions: "", profile: "" };
  const providers = providerClients.definitions.map((def) => ({
    id: def.driverKind,
    name: def.label,
  }));
  const update = (patch: Partial<Preferences>) => set((prev) => ({ ...prev, ...patch }));
  const updateProvider = (patch: Partial<typeof provider>) =>
    update({ providers: { ...p.providers, [driver]: { ...provider, ...patch } } });
  const updateProfile = (patch: { name?: string; speech?: string }) =>
    update({
      profiles: p.profiles.map((item) => (item === profile ? { ...item, ...patch } : item)),
    });
  const add = () => {
    const id = randomUUID();
    const number = p.profiles.length + 1;
    update({
      profiles: [...p.profiles, { id, name: gt`Profile ${{ number }}`, speech: "" }],
      profile: p.profiles.length ? p.profile : id,
    });
    edit(id);
  };
  const remove = () => {
    if (!profile || !window.confirm(gt`Delete this profile and reset its selections?`)) return;
    update({
      profiles: p.profiles.filter((item) => item.id !== profile.id),
      profile: p.profile === profile.id ? "" : p.profile,
      providers: Object.fromEntries(
        Object.entries(p.providers).map(([key, value]) => [
          key,
          value.profile === profile.id ? { ...value, profile: "" } : value,
        ]),
      ),
      threads: Object.fromEntries(Object.entries(p.threads).filter(([, v]) => v !== profile.id)),
    });
    edit(undefined);
  };
  const load = async (input: File) => {
    const invalidFile = () =>
      setError(gt`Choose a text or Markdown file of up to 2,400 characters.`);
    try {
      if (input.size > limit * 4) return invalidFile();
      const text = await input.text();
      if (text.length > limit || text.includes("\0")) return invalidFile();
      if (p.instructions && !window.confirm(gt`Replace your shared instructions?`)) return;
      update({ instructions: text });
      setError("");
    } catch {
      invalidFile();
    }
  };
  const shared = gt`Shared instructions`;
  return (
    <SettingsPageContainer>
      <SettingsSection id="personalization" title={gt`Personalization`}>
        <SettingsRow
          title={gt`Use personalization`}
          description={gt`Saved on this device. Your next chat message includes these preferences in its context and history. Turning this off keeps your settings and leaves previous messages and CLI files unchanged.`}
          control={
            <Switch
              aria-label={gt`Use personalization`}
              checked={p.enabled}
              onCheckedChange={(enabled) => update({ enabled })}
            />
          }
        />
        <SettingsRow
          title={gt`Default personality`}
          description={gt`Change the profile or turn it off for a single thread in the composer.`}
          control={
            <StylePicker
              label={gt`Default personality`}
              value={p.profile || "none"}
              options={[{ id: "none", name: gt`No profile` }, ...p.profiles]}
              change={(id) => update({ profile: id === "none" ? "" : id })}
            />
          }
        />
      </SettingsSection>
      <SettingsSection
        id="speech-profiles"
        title={gt`Personality and speech`}
        headerAction={<Button size="sm" variant="outline" onClick={add}>{gt`New profile`}</Button>}
      >
        <div className="grid gap-3 p-4">
          {profile ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {p.profiles.length > 1 ? (
                  <StylePicker
                    label={gt`Edit profile`}
                    value={profile.id}
                    options={p.profiles}
                    change={edit}
                  />
                ) : null}
                <div className="min-w-32 flex-1">
                  <Input
                    aria-label={gt`Profile name`}
                    placeholder={gt`Profile name`}
                    maxLength={48}
                    value={profile.name}
                    onChange={(e) => updateProfile({ name: e.currentTarget.value })}
                  />
                </div>
                <Button size="sm" variant="ghost" onClick={remove}>{gt`Delete`}</Button>
              </div>
              <Notes
                label={gt`How should the agent speak?`}
                value={profile.speech}
                change={(speech) => updateProfile({ speech })}
                placeholder={gt`Warm, playful and direct. Use contractions and short sentences. Call me by my nickname.`}
              />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{gt`Create a profile for each speaking style. Describe the tone, vocabulary, pacing and how you like to be addressed.`}</p>
          )}
        </div>
      </SettingsSection>
      <SettingsSection
        id="shared-instructions"
        title={shared}
        headerAction={
          <Switch
            aria-label={shared}
            checked={p.sharedEnabled}
            onCheckedChange={(sharedEnabled) => update({ sharedEnabled })}
          />
        }
      >
        <div className="grid gap-3 p-4">
          <Textarea
            aria-label={shared}
            rows={3}
            maxLength={limit}
            value={p.instructions}
            onChange={(event) => update({ instructions: event.currentTarget.value })}
            placeholder={gt`Preferences for every provider and profile`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <input
              hidden
              type="file"
              accept=".md,.txt,text/plain,text/markdown"
              ref={file}
              onChange={(e) => {
                const input = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (input) void load(input);
              }}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => file.current?.click()}
            >{gt`Import file`}</Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!p.instructions}
              onClick={() => {
                const link = document.createElement("a");
                link.download = "Personalization.md";
                link.href =
                  "data:text/markdown;charset=utf-8," + encodeURIComponent(p.instructions);
                link.click();
              }}
            >{gt`Export Markdown`}</Button>
            {error ? (
              <span role="alert" className="text-sm text-destructive">
                {error}
              </span>
            ) : null}
          </div>
        </div>
      </SettingsSection>
      <SettingsSection id="provider-personality" title={gt`Provider preferences`}>
        <div className="grid gap-3 p-4">
          <div className="flex flex-wrap gap-2">
            <StylePicker
              label={gt`Provider`}
              value={driver}
              options={providers}
              change={pickDriver}
            />
            <StylePicker
              label={gt`Provider personality`}
              value={provider.profile || "default"}
              options={[
                { id: "default", name: gt`Use default` },
                { id: "off", name: gt`Off` },
                ...p.profiles,
              ]}
              change={(id) => updateProvider({ profile: id === "default" ? "" : id })}
            />
          </div>
          <Notes
            label={gt`Extra instructions for this provider`}
            value={provider.instructions}
            change={(instructions) => updateProvider({ instructions })}
          />
        </div>
      </SettingsSection>
      <SettingsSection id="personal-memory" title={gt`Memory`}>
        <SettingsRow
          title={gt`Learn explicit preferences`}
          description={gt`Start a message with “Remember that” to save a single line here. Saved notes apply to all personalized chats. Edit or erase them below.`}
          control={
            <Switch
              aria-label={gt`Learn explicit preferences`}
              checked={p.learning}
              onCheckedChange={(learning) => update({ learning })}
            />
          }
        />
        <div className="p-4">
          <Notes
            label={gt`Remembered preferences`}
            value={p.memory}
            change={(memory) => update({ memory })}
          />
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
