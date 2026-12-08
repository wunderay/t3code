import { describe, expect, it } from "vite-plus/test";

import { lastSignInLink } from "./ProviderSignInLink.logic";

describe("lastSignInLink", () => {
  it("reads the full URL of an OSC 8 hyperlink whose visible text is wrapped", () => {
    const url = "https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz";
    const output = `Browser didn't open? Use the url below:\r\n\u001b]8;;${url}\u0007https://claude.ai/oauth/auth\r\norize?code=true\u001b]8;;\u0007\r\n`;
    expect(lastSignInLink(output)).toBe(url);
  });

  it("reads a plain URL between colour codes and drops trailing punctuation", () => {
    const output =
      "\u001b[1mOpen\u001b[0m \u001b[36mhttps://auth.openai.com/codex/device?x=1\u001b[0m.\r\n";
    expect(lastSignInLink(output)).toBe("https://auth.openai.com/codex/device?x=1");
  });

  it("prefers the newest link and ignores output without one", () => {
    expect(lastSignInLink("https://a.example/1\nhttps://b.example/2\n")).toBe(
      "https://b.example/2",
    );
    expect(lastSignInLink("Waiting for sign-in…")).toBeUndefined();
  });

  it("rejoins a plain URL the terminal wrapped at its width", () => {
    const url = `https://claude.ai/oauth/authorize?code=true&state=${"x".repeat(150)}`;
    const lines = [`Browser didn't open? Use the url below to sign in:`];
    for (let offset = 0; offset < url.length; offset += 80)
      lines.push(url.slice(offset, offset + 80));
    lines.push("", "Paste code here if prompted >");
    expect(lastSignInLink(lines.join("\r\n"))).toBe(url);
  });

  it("copies the sign-in link rather than a help link printed after it", () => {
    expect(
      lastSignInLink(
        "Open https://auth.example.com/device?code=1\nDocs: https://docs.example.com/help\n",
      ),
    ).toBe("https://auth.example.com/device?code=1");
  });

  it("keeps a closing parenthesis the URL opened", () => {
    expect(lastSignInLink("see https://en.example.org/wiki/A_(b)")).toBe(
      "https://en.example.org/wiki/A_(b)",
    );
    expect(lastSignInLink("(https://a.example/x)")).toBe("https://a.example/x");
  });

  it("does not take a docs page or an auth host's docs for the sign-in link", () => {
    const signIn = "https://example.com/auth?flow=1";
    for (const docs of [
      "https://docs.example.com/authentication",
      "https://auth.example.com/docs",
      "https://example.com/auth-docs",
    ])
      expect(lastSignInLink(`Sign in: ${signIn}\nHelp: ${docs}\n`)).toBe(signIn);
  });
});
