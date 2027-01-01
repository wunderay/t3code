import { useAtomValue } from "@effect/atom-react";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { assetEnvironment } from "~/state/assets";
import { useEnvironmentLabel } from "~/state/environments";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { FileSurfaceNotice } from "./fileSurfaceChrome";

/** Says which copy of a file is open, or why none is, while its environment is away. */
export function SavedCopyNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const environment = useEnvironmentLabel(props.environmentId) ?? gt`This environment`;
  const file = useAtomValue(
    assetEnvironment.savedFile({
      environmentId: props.environmentId,
      input: { resource: props.resource },
    }),
  );
  if (file === null) return null;
  return (
    <FileSurfaceNotice>
      {file.state === "saved"
        ? gt`${{ environment }} is offline. This copy was saved ${{ time: formatDateTimeTimestamp(new Date(file.savedAt).toISOString(), timestampFormat) }}.`
        : file.state === "too-large"
          ? gt`${{ environment }} is offline. This file (${{ size: formatAttachmentSize(file.size, m, locale) }}) is too large to keep on this device.`
          : gt`${{ environment }} is offline. This file was not saved on this device.`}
    </FileSurfaceNotice>
  );
}
