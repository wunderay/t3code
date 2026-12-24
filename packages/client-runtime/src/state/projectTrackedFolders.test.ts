import { describe, expect, it } from "vite-plus/test";

import { appendTrackedFolders, trackedFolderFromPath } from "./projectTrackedFolders.ts";

describe("appendTrackedFolders", () => {
  it("keeps tracked folders a scan did not return and skips ones already tracked", () => {
    expect(
      appendTrackedFolders(
        [
          { path: "/elsewhere/tools", name: "tools" },
          { path: "/work/api", name: "API" },
        ],
        [
          { path: "/work/api", name: "api" },
          { path: "/work/web", name: "web" },
        ],
      ),
    ).toEqual([
      { path: "/elsewhere/tools", name: "tools" },
      { path: "/work/api", name: "API" },
      { path: "/work/web", name: "web" },
    ]);
  });
});

describe("trackedFolderFromPath", () => {
  it("names an absolute folder after its last segment", () => {
    expect(trackedFolderFromPath("/srv/repos/tools")).toEqual({
      path: "/srv/repos/tools",
      name: "tools",
    });
    expect(trackedFolderFromPath("C:\\work\\api")).toEqual({ path: "C:\\work\\api", name: "api" });
  });

  it("refuses a path the host would have to resolve", () => {
    expect(trackedFolderFromPath("~/code/tools")).toBeNull();
    expect(trackedFolderFromPath("tools")).toBeNull();
  });

  it("caps the name at 128 characters without splitting a surrogate pair", () => {
    const name = `${"a".repeat(127)}😀`;
    expect(trackedFolderFromPath(`/srv/${name}`)?.name).toBe("a".repeat(127));
  });
});
