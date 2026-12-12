import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import { Pressable } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerStash } from "./useComposerStash";
import type { ThreadTranscriptImport } from "./useThreadTranscriptImport";

const ATTACHMENT_MENU_ACTIONS: MenuAction[] = [
  { id: "photos", title: msg("Photo Library"), image: "photo" },
  { id: "files", title: msg("Choose Files"), image: "folder" },
];

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles: boolean;
  readonly onPickMedia: () => Promise<void>;
  readonly onPickFiles: () => Promise<void>;
  readonly threadImport?: ThreadTranscriptImport | null;
  readonly stash?: ComposerStash | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const stash = props.stash ?? null;
  // Stashing needs no file uploads, so it keeps the menu on servers that take none.
  const offersStash =
    stash !== null &&
    (stash.canStash || stash.stashBlockedReason !== null || stash.entries.length > 0);
  const usesMenu = !props.disabled && (props.supportsFiles || offersStash || !!props.threadImport);
  const button = (
    <Pressable
      accessibilityLabel={gt`Add attachment`}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      disabled={props.disabled}
      onPress={usesMenu ? undefined : () => void props.onPickMedia()}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  if (!usesMenu) {
    return button;
  }

  return (
    <Menu
      accessible
      accessibilityLabel={gt`Add attachment`}
      accessibilityRole="button"
      actions={[
        ...ATTACHMENT_MENU_ACTIONS.filter(
          (action) => props.supportsFiles || action.id !== "files",
        ).map((action) => ({ ...action, title: m(action.title) })),
        ...(props.threadImport
          ? [{ id: "thread", title: gt`Thread from another environment`, image: "bubble.left" }]
          : []),
        ...(stash !== null && (stash.canStash || stash.stashBlockedReason !== null)
          ? [
              {
                id: "stash",
                title: gt`Stash prompt`,
                image: "tray.and.arrow.down",
                ...(stash.stashBlockedReason
                  ? {
                      subtitle: stash.stashBlockedReason,
                      attributes: { disabled: true },
                    }
                  : {}),
              },
            ]
          : []),
        ...(stash !== null && stash.entries.length > 0
          ? [
              {
                id: "stashed",
                title: gt`Stashed prompts`,
                image: "tray.and.arrow.up",
                subactions: stash.entries.map((entry) => ({
                  id: `stash-entry:${entry.id}`,
                  title: entry.preview,
                  subactions: [
                    { id: `stash-restore:${entry.id}`, title: gt`Restore` },
                    {
                      id: `stash-delete:${entry.id}`,
                      title: gt`Delete`,
                      attributes: { destructive: true },
                    },
                  ],
                })),
              },
            ]
          : []),
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "photos") {
          void props.onPickMedia();
        } else if (nativeEvent.event === "files") {
          void props.onPickFiles();
        } else if (nativeEvent.event === "stash") {
          stash?.onStash();
        } else if (nativeEvent.event.startsWith("stash-restore:")) {
          stash?.onRestore(nativeEvent.event.slice("stash-restore:".length));
        } else if (nativeEvent.event.startsWith("stash-delete:")) {
          stash?.onDelete(nativeEvent.event.slice("stash-delete:".length));
        } else if (nativeEvent.event === "thread") {
          props.threadImport?.onOpen();
        }
      }}
    >
      {button}
    </Menu>
  );
}
