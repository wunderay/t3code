import type { ThreadIsolationOverride, ThreadIsolationPolicy } from "@t3tools/contracts";
import {
  isWindowsDrivePath,
  isPosixAbsolutePath,
  normalizeProjectPathForComparison,
  normalizeProjectPathForDispatch,
} from "@t3tools/shared/path";

type FolderGrant = "readableFolders" | "writableFolders";

export function sandboxFolderPath(input: string, windows: boolean) {
  const path = normalizeProjectPathForDispatch(input);
  const absolute = windows ? isWindowsDrivePath(path) : isPosixAbsolutePath(path);
  if (!absolute || /^(?:[a-z]:)?[\\/]*$/i.test(path) || /[\0\r\n]/.test(path)) return null;
  const segments = path.split(windows ? /[\\/]/ : "/");
  if (segments.some((part) => part === "." || part === "..")) return null;
  return path;
}

export function changeSandboxFolder(
  defaults: Pick<ThreadIsolationPolicy, FolderGrant>,
  override: ThreadIsolationOverride,
  path: string,
  grant: FolderGrant | null,
): ThreadIsolationOverride {
  const key = normalizeProjectPathForComparison(path);
  const next = { ...override };
  for (const field of ["readableFolders", "writableFolders"] as const) {
    const current = override[field] ?? defaults[field];
    const others = current.filter((folder) => normalizeProjectPathForComparison(folder) !== key);
    if (grant === field) next[field] = [...others, path];
    else if (others.length !== current.length) next[field] = others;
  }
  if (grant !== null) next.refuseUnisolated = true;
  return next;
}

export function resetSandboxFolders(override: ThreadIsolationOverride) {
  const { readableFolders: _read, writableFolders: _write, ...rest } = override;
  return Object.keys(rest).length ? rest : null;
}
