import { T } from "gt-react";

/** The sign-in link as selectable text, for browsers where the clipboard is unavailable. */
export function SignInLinkText({ url }: { readonly url: string }) {
  return (
    <p className="py-2 text-xs text-muted-foreground">
      <T>Or open this link in any browser:</T>{" "}
      <code className="select-all break-all font-mono text-foreground">{url}</code>
    </p>
  );
}
