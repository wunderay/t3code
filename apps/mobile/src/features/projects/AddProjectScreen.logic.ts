import { newTaskFlowKey } from "../threads/new-task-flow-state";
import { isDraftThreadRoute, type NewTaskDraftRouteParams } from "../threads/thread-route-state";

// Server reads one MiB per file. Limit picks across searches to one full server listing.
export const COPY_FILE_LIMIT = 200;
export const COPY_BYTE_LIMIT = 1024 * 1024;

export function cloneFilePath(
  repositoryRoot: string | undefined,
  workspaceRoot: string,
  path: string,
) {
  const root = repositoryRoot?.replace(/[\\/]+$/, "");
  const suffix = root && workspaceRoot.startsWith(root) ? workspaceRoot.slice(root.length) : "";
  const prefix = /^[\\/]/.test(suffix)
    ? suffix.slice(1).replaceAll("\\", "/").replace(/\/+$/, "")
    : "";
  const relative = prefix ? prefix + "/" + path : path;
  if (
    relative.includes("\\") ||
    relative.includes(":") ||
    relative
      .split("/")
      .some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
  )
    return null;
  return relative;
}

interface StackRoute {
  readonly key: string;
  readonly name: string;
  readonly params?: object;
}

const firstParam = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * The draft whose project chooser opened Add project, so the added project is picked for it as
 * choosing one in the chooser is. Null when Add project opened from anywhere else.
 */
export function chooserDraftKey(
  routes: ReadonlyArray<StackRoute>,
  readFlowDraftKey: (flowKey: string) => string | null,
): string | null {
  const chooserIndex = routes.findLastIndex((route) => !route.name.startsWith("AddProject"));
  const chooser = routes[chooserIndex];
  if (chooser?.name !== "NewTaskProject") return null;
  const savedDraftId = firstParam((chooser.params as { draftId?: string | string[] })?.draftId);
  if (savedDraftId !== undefined) return savedDraftId;
  const draftRoute = routes[chooserIndex - 1];
  if (draftRoute === undefined || !isDraftThreadRoute(draftRoute)) return null;
  const flowKey = newTaskFlowKey(draftRoute);
  const draft = (draftRoute.params as { draft: NewTaskDraftRouteParams }).draft;
  return (flowKey && readFlowDraftKey(flowKey)) ?? firstParam(draft.draftId) ?? null;
}
