import { useAtomValue } from "@effect/atom-react";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../i18n/messages.ts";
import { assetEnvironment } from "../state/assets.ts";
import { environmentPresentations } from "../state/environments.ts";
import { useUnadjustedBottomInset } from "./bottomInsets.ts";
import { useSafeArea } from "./safeArea.ts";
import { useTheme } from "./theme.ts";

/** Says which copy of a file is open, or why none is, while its environment is away. */
export function SavedCopyNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
}) {
  const m = useMessages();
  const theme = useTheme();
  const locale = useFormattingLocale();
  const insets = useSafeArea("left", "right");
  const bottomInset = useUnadjustedBottomInset();
  const presentation = useAtomValue(environmentPresentations.presentationAtom(props.environmentId));
  const environment = presentation?.entry.target.label ?? m(msg("This environment"));
  const file = useAtomValue(
    assetEnvironment.savedFile({
      environmentId: props.environmentId,
      input: { resource: props.resource },
    }),
  );
  if (file === null) return null;
  return (
    <View
      layout={{
        paddingTop: 8,
        paddingBottom: bottomInset + 8,
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
      }}
      style={{ background: theme.groupedCard }}
    >
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {file.state === "saved"
          ? m(
              msg`${{ environment }} is offline. This copy was saved ${{ time: new Date(file.savedAt).toLocaleString(locale) }}.`,
            )
          : file.state === "too-large"
            ? m(
                msg`${{ environment }} is offline. This file (${{ size: formatAttachmentSize(file.size, m, locale) }}) is too large to keep on this device.`,
              )
            : m(msg`${{ environment }} is offline. This file was not saved on this device.`)}
      </Text>
    </View>
  );
}
