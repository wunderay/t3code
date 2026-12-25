import type { PrivacyPreferences } from "@t3tools/contracts/settings";
import { msg } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

type PrivacyKey = keyof PrivacyPreferences;

/** Web's privacy switches, in web's order and words; a Record so a new key cannot be missed. */
export const PRIVACY_OPTIONS: Record<
  PrivacyKey,
  { readonly icon: AppSymbolName; readonly label: string; readonly description: string }
> = {
  productAnalytics: {
    icon: "chart.bar.xaxis",
    label: msg("Product analytics"),
    description: msg(
      "Allow T3/PostHog to receive installation and feature-use metadata. Prompts and code are not part of these analytics.",
    ),
  },
  diagnosticExports: {
    icon: "stethoscope",
    label: msg("Diagnostic exports"),
    description: msg(
      "Allow configured services to receive traces, metrics and logs, which may contain paths and errors. Local diagnostic files stay available when this is off.",
    ),
  },
  connect: {
    icon: "cloud",
    label: msg("T3 Connect"),
    description: msg(
      "Allow Connect sign-in, remote tunnel activation and recovery. Provider sign-in and local coding remain available when this is off.",
    ),
  },
  activityPublishing: {
    icon: "text.bubble",
    label: msg("Activity sharing"),
    description: msg(
      "Allow project/thread titles, model and activity status to reach the Connect relay. Requires Connect and its publication preference.",
    ),
  },
  externalIcons: {
    icon: "globe",
    label: msg("External icons"),
    description: msg(
      "Allow Google, website and registry CDN icon requests when links or providers are displayed.",
    ),
  },
  remoteMedia: {
    icon: "photo",
    label: msg("Remote images and videos"),
    description: msg(
      "Allow displayed remote media to contact external websites automatically. Local screenshots and attachments remain available when this is off.",
    ),
  },
  codexReporting: {
    icon: "tray.and.arrow.up",
    label: msg("Codex optional reporting"),
    description: msg(
      "Allow Codex's normal analytics, feedback and diagnostic export settings. Required model requests continue either way.",
    ),
  },
  claudeReporting: {
    icon: "tray.and.arrow.up",
    label: msg("Claude optional reporting"),
    description: msg(
      "Allow Claude's normal telemetry, error reporting and feedback surveys. Required model requests continue either way.",
    ),
  },
};

export const PRIVACY_KEYS = Object.keys(PRIVACY_OPTIONS) as ReadonlyArray<PrivacyKey>;
