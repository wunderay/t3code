import { describe, expect, it } from "vite-plus/test";
import { changeSandboxFolder, resetSandboxFolders, sandboxFolderPath } from "./sandboxFolders";

describe("sandbox folder choices", () => {
  it("moves a folder between grants without widening access or overriding unrelated fields", () => {
    const defaults = {
      readableFolders: ["C:\\Projects\\Guide"],
      writableFolders: ["C:\\Projects\\Build"],
    };
    const write = changeSandboxFolder(
      defaults,
      { network: "provider" },
      "c:/projects/guide/",
      "writableFolders",
    );
    expect(write).toEqual({
      network: "provider",
      refuseUnisolated: true,
      readableFolders: [],
      writableFolders: ["C:\\Projects\\Build", "c:/projects/guide/"],
    });
    const read = changeSandboxFolder(defaults, write, "C:\\Projects\\Guide", "readableFolders");
    expect(read.writableFolders).toEqual(defaults.writableFolders);
    expect(read.readableFolders).toEqual(defaults.readableFolders);
    const removed = changeSandboxFolder(defaults, read, "c:/projects/guide", null);
    expect(removed.readableFolders).toEqual([]);
    expect(resetSandboxFolders(removed)).toEqual({ network: "provider", refuseUnisolated: true });
    expect(resetSandboxFolders({ readableFolders: [] })).toBeNull();
    expect(defaults.readableFolders).toEqual(["C:\\Projects\\Guide"]);
  });

  it("uses explicit local folders for the host OS and keeps spaces intact", () => {
    expect(sandboxFolderPath(" C:\\Projects\\My App\\ ", true)).toBe("C:\\Projects\\My App");
    expect(sandboxFolderPath("/work/My App", false)).toBe("/work/My App");
    for (const path of [
      "C:",
      "C:\\",
      "C:\\Projects\\..",
      "C:relative",
      "\\\\host\\share",
      "/work",
      "~",
      "",
    ]) {
      expect(sandboxFolderPath(path, true)).toBeNull();
    }
    for (const path of ["/", "/work/../", "C:\\Projects", "relative"]) {
      expect(sandboxFolderPath(path, false)).toBeNull();
    }
  });
});
