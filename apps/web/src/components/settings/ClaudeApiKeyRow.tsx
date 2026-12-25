import { hasClaudeApiKey, withClaudeApiKey } from "@t3tools/client-runtime/provider-accounts";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow } from "./settingsLayout";

/** Sets, replaces or removes the Anthropic API key a Claude instance bills its turns to. */
export function ClaudeApiKeyRow({
  instance,
  environmentLabel,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const gt = useGT();
  const saved = hasClaudeApiKey(instance);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);

  async function save(apiKey: string) {
    setPending(true);
    const environment = withClaudeApiKey(instance.environment, apiKey);
    const { environment: _previous, ...rest } = instance;
    const succeeded = await onUpdate(environment.length > 0 ? { ...rest, environment } : rest);
    setPending(false);
    if (succeeded) setDraft("");
  }

  return (
    <SettingsRow
      title={gt`API key`}
      description={
        saved
          ? gt`Turns bill to this Anthropic API key, ahead of any Claude sign-in.`
          : gt`Bill turns to an Anthropic API key instead of a Claude sign-in. Stored as a secret on ${{ environment: environmentLabel }}.`
      }
      control={
        <form
          className="flex min-w-0 flex-wrap items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim()) void save(draft);
          }}
        >
          <Input
            aria-label={gt`Anthropic API key`}
            type="password"
            autoComplete="off"
            className="w-56"
            placeholder={saved ? gt`Replace key` : "sk-ant-…"}
            value={draft}
            disabled={readOnly || pending}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={readOnly || pending || !draft.trim()}
          >
            {saved ? gt({ context: "verb, replaces a saved key" })`Replace` : gt`Save`}
          </Button>
          {saved ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={readOnly || pending}
              onClick={() => {
                void ensureLocalApi()
                  .dialogs.confirm(
                    gt`Remove the Anthropic API key on ${{ environment: environmentLabel }}? Claude then uses this account's sign-in, if it has one.`,
                  )
                  .then((confirmed) => {
                    if (confirmed) void save("");
                  });
              }}
            >
              <T>Remove</T>
            </Button>
          ) : null}
        </form>
      }
    />
  );
}
