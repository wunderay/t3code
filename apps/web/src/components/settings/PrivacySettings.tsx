import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import type { PrivacyPreferences } from "@t3tools/contracts/settings";
import { privacyChanges } from "@t3tools/shared/privacy";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings } from "./useScopedSettings";

const OPTIONS = [
  [
    "productAnalytics",
    msg("Product analytics"),
    msg(
      "Allow T3/PostHog to receive installation and feature-use metadata. Prompts and code are not part of these analytics.",
    ),
  ],
  [
    "diagnosticExports",
    msg("Diagnostic exports"),
    msg(
      "Allow configured services to receive traces, metrics and logs, which may contain paths and errors. Local diagnostic files stay available when this is off.",
    ),
  ],
  [
    "connect",
    msg("T3 Connect"),
    msg(
      "Allow Connect sign-in, remote tunnel activation and recovery. Provider sign-in and local coding remain available when this is off.",
    ),
  ],
  [
    "activityPublishing",
    msg("Activity sharing"),
    msg(
      "Allow project/thread titles, model and activity status to reach the Connect relay. Requires Connect and its publication preference.",
    ),
  ],
  [
    "externalIcons",
    msg("External icons"),
    msg(
      "Allow Google, website and registry CDN icon requests when links or providers are displayed.",
    ),
  ],
  [
    "remoteMedia",
    msg("Remote images and videos"),
    msg(
      "Allow displayed remote media to contact external websites automatically. Local screenshots and attachments remain available when this is off.",
    ),
  ],
  [
    "codexReporting",
    msg("Codex optional reporting"),
    msg(
      "Allow Codex's normal analytics, feedback and diagnostic export settings. Required model requests continue either way.",
    ),
  ],
  [
    "claudeReporting",
    msg("Claude optional reporting"),
    msg(
      "Allow Claude's normal telemetry, error reporting and feedback surveys. Required model requests continue either way.",
    ),
  ],
] as const satisfies ReadonlyArray<readonly [keyof PrivacyPreferences, string, string]>;

export function PrivacySettings() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();
  if (scope.kind !== "environment" || !environment) {
    return (
      <SettingsSection title={gt`Privacy and data sharing`} id="privacy">
        <p className="text-sm text-muted-foreground">
          <T>Choose one environment to change its privacy settings.</T>
        </p>
      </SettingsSection>
    );
  }
  return <PrivacyForm key={environment.environmentId} />;
}

function PrivacyForm() {
  const gt = useGT();
  const m = useMessages();
  const { environment } = useSettingsScope();
  const saved = useScopedSettings((settings) => settings.privacy);
  const [draft, setDraft] = useState<Partial<PrivacyPreferences>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const canEdit = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environment?.environmentId ?? null),
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const values = { ...saved, ...draft };
  const changes = privacyChanges(saved, draft);
  return (
    <SettingsSection title={gt`Privacy and data sharing`} id="privacy">
      <p className="text-sm text-muted-foreground">
        <T>
          Optional third-party requests are off by default. Model prompts, code context and
          coding-service requests still go to the providers you use. Saved changes apply after
          quitting and reopening T3 Code.
        </T>
      </p>
      {OPTIONS.map(([key, title, description]) => (
        <SettingsRow
          key={key}
          title={m(title)}
          description={m(description)}
          serverScoped
          settingKeys={["privacy"]}
          control={
            <Switch
              aria-label={m(title)}
              checked={values[key]}
              disabled={!canEdit || saving}
              onCheckedChange={(checked) => {
                setDraft((previous) => ({ ...previous, [key]: checked }));
                setMessage(null);
              }}
            />
          }
        />
      ))}
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          disabled={!canEdit || !changes || saving}
          onClick={async () => {
            if (!environment || !changes) return;
            setSaving(true);
            const result = await update({
              environmentId: environment.environmentId,
              input: { patch: { privacy: changes } },
            });
            setSaving(false);
            if (result._tag === "Success") {
              setDraft({});
              setMessage(gt`Saved. Quit T3 Code and reopen it from its shortcut to apply.`);
            }
          }}
        >
          {saving ? gt`Saving…` : gt`Save privacy settings`}
        </Button>
        <span className="text-sm text-muted-foreground" role="status">
          {message}
        </span>
      </div>
    </SettingsSection>
  );
}
