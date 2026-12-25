import { CheckIcon, CopyIcon } from "lucide-react";
import { msg, T, useGT } from "gt-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Copies a sign-in link during the click, which keeps the clipboard's user activation. */
export function CopySignInLinkButton({
  url,
  disabled,
  onCopied,
  onError,
}: {
  readonly url: string;
  readonly disabled?: boolean;
  readonly onCopied?: () => Promise<unknown>;
  readonly onError: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "Provider sign-in link",
      unavailableMessage: msg("Clipboard API is unavailable while copying Provider sign-in link."),
      failureMessage: msg("Failed to copy Provider sign-in link to the clipboard."),
    },
    onCopy: () => void onCopied?.().catch(onError),
    onError,
  });
  const label = isCopied ? gt`Copied` : gt`Copy sign-in link`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          size="icon-sm"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() => copyToClipboard(url, undefined)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      }
      label={label}
    />
  );
}

/** The sign-in link as selectable text, for browsers where the clipboard is unavailable. */
export function SignInLinkText({ url }: { readonly url: string }) {
  return (
    <p className="py-2 text-xs text-muted-foreground">
      <T>Or open this link in any browser:</T>{" "}
      <code className="select-all break-all font-mono text-foreground">{url}</code>
    </p>
  );
}
