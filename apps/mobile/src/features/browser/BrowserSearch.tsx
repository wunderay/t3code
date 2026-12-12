import {
  BrowserSearchEngine,
  DEFAULT_BROWSER_SEARCH_ENGINE,
  BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH,
} from "@t3tools/contracts/settings";
import { isValidSearchUrlTemplate } from "@t3tools/shared/preview";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import type { Preferences } from "../../persistence/mobile-preferences";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingField } from "../settings/components/SettingField";

export function BrowserSearch({
  preferences,
  disabled,
}: {
  preferences: Preferences;
  disabled: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const save = useAtomCommand(saveMobilePreferences);
  const engine = preferences.browserSearchEngine ?? DEFAULT_BROWSER_SEARCH_ENGINE;
  const custom = preferences.browserCustomSearchUrl ?? "";
  const labels = {
    duckduckgo: "DuckDuckGo",
    google: "Google",
    bing: "Bing",
    brave: "Brave Search",
    kagi: "Kagi",
    ecosia: "Ecosia",
    custom: gt({ context: "custom search engine" })`Custom`,
  };
  return (
    <ListSection>
      <ListActionRow
        label={gt`Search engine`}
        description={labels[engine]}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <>
          {BrowserSearchEngine.literals.map((key) => (
            <ListChoiceRow
              key={key}
              label={labels[key]}
              disabled={disabled}
              selected={engine === key}
              onPress={() => {
                void save({ browserSearchEngine: key });
                setExpanded(key === "custom");
              }}
            />
          ))}
          {engine === "custom" ? (
            <SettingField
              label={gt`Custom search URL`}
              value={custom}
              description={gt`Use %s where the search terms go.`}
              disabled={disabled}
              validate={(url) =>
                url.length <= BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH && isValidSearchUrlTemplate(url)
                  ? null
                  : gt`Enter an http or https URL containing %s.`
              }
              onSave={(browserCustomSearchUrl) => void save({ browserCustomSearchUrl })}
            />
          ) : null}
          {engine !== DEFAULT_BROWSER_SEARCH_ENGINE || custom ? (
            <ListActionRow
              label={gt`Reset search engine to default`}
              disabled={disabled}
              onPress={() =>
                void save({
                  browserSearchEngine: DEFAULT_BROWSER_SEARCH_ENGINE,
                  browserCustomSearchUrl: "",
                })
              }
            />
          ) : null}
        </>
      ) : null}
    </ListSection>
  );
}
