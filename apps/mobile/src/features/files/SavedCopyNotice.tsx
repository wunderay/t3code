import { useAtomValue } from "@effect/atom-react";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { assetEnvironment } from "../../state/assets";
import { useEnvironmentPresentation } from "../../state/presentation";

/** Says which copy of a file is open, or why none is, while its environment is away. */
export function SavedCopyNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const insets = useSafeAreaInsets();
  const { presentation } = useEnvironmentPresentation(props.environmentId);
  const environment = presentation?.entry.target.label ?? gt`This environment`;
  const file = useAtomValue(
    assetEnvironment.savedFile({
      environmentId: props.environmentId,
      input: { resource: props.resource },
    }),
  );
  if (file === null) return null;
  return (
    <View
      className="border-t border-border bg-sheet px-4 pt-2"
      style={{ paddingBottom: insets.bottom + 8 }}
    >
      <Text className="text-xs leading-snug text-foreground-muted">
        {file.state === "saved"
          ? gt`${{ environment }} is offline. This copy was saved ${{ time: new Date(file.savedAt).toLocaleString(locale) }}.`
          : file.state === "too-large"
            ? gt`${{ environment }} is offline. This file (${{ size: formatAttachmentSize(file.size, m, locale) }}) is too large to keep on this device.`
            : gt`${{ environment }} is offline. This file was not saved on this device.`}
      </Text>
    </View>
  );
}
