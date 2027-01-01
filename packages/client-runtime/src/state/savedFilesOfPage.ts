import type { AssetResource } from "@t3tools/contracts/assets";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import {
  absoluteFilePathMatches,
  blankMarkdownCode,
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  inlineCodeFilePathCandidate,
  resolveMarkdownFileLink,
} from "@t3tools/shared/markdownLinks";
import {
  fileBasename,
  isHostPath,
  isWindowsAbsolutePath,
  resolveWorkspaceFilePath,
} from "@t3tools/shared/path";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

import { turnItemOutputImages } from "../work-log/itemDetail.ts";

const MAX_ASSET_PATH_LENGTH = 4096;
const HTML_MIME_TYPE = "text/html; charset=utf-8";

export interface PageFile {
  readonly key: string;
  readonly resource: AssetResource;
  /** Ends with the extension that a saved copy keeps. */
  readonly fileName: string;
  /** Null when only the answer to the download names it. */
  readonly mimeType: string | null;
}

/** One spelling per file, so a link, a chip and the file tree find the same copy. */
function hostFileKey(path: string, root: string | null): string | null {
  if (!isHostPath(path) && root === null) return null;
  const absolute = root === null ? path : resolveWorkspaceFilePath(path, root);
  const isWindows = isWindowsAbsolutePath(absolute);
  const segments: string[] = [];
  for (const segment of (isWindows ? absolute.replaceAll("\\", "/") : absolute).split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  const normalized = segments.join("/");
  return `file:${isWindows ? normalized.toLowerCase() : normalized}`;
}

/** Where a copy of `resource` is listed, or null for one that is never kept. */
export function savedFileKey(
  resource: AssetResource,
  threadRoot: (threadId: ThreadId) => string | null,
): string | null {
  switch (resource._tag) {
    case "attachment":
      // An MCP app document needs its live host.
      return resource.renderIntent === undefined ? `attachment:${resource.attachmentId}` : null;
    case "tool-output-image":
      return `tool-output-image:${JSON.stringify([resource.threadId, resource.itemId, resource.index])}`;
    case "workspace-file":
    case "media-file":
      return hostFileKey(resource.path, threadRoot(resource.threadId));
    case "draft-workspace-file":
      return hostFileKey(resource.path, resource.cwd);
    default:
      return null;
  }
}

/**
 * The type a copy opens as. Without the host's sandboxing headers it must not be what a sender
 * declares: a page called `report.pdf` would open in the PDF viewer, whose frame is not sandboxed.
 */
function copyMimeType(fileName: string): string | null {
  const mimeType = hostPreviewMimeTypeFromExtension(fileName.slice(fileName.lastIndexOf(".")));
  return mimeType === "text/html" ? HTML_MIME_TYPE : mimeType;
}

function filePathsInMarkdown(text: string, root: string | null): ReadonlyArray<string> {
  return [
    ...extractMarkdownLinkHrefs(text),
    ...extractInlineCodeSpans(text).flatMap((span) => inlineCodeFilePathCandidate(span) ?? []),
    ...absoluteFilePathMatches(blankMarkdownCode(text)).map(({ href }) => href),
  ].flatMap((href) => {
    const path = resolveMarkdownFileLink(href, root ?? undefined)?.position.path;
    return path === undefined || /[/\\]$/.test(path) || path.length > MAX_ASSET_PATH_LENGTH
      ? []
      : [path];
  });
}

function resourcesOfItem(
  item: OrchestrationV2TurnItem,
  threadId: ThreadId,
  root: string | null,
): ReadonlyArray<Omit<PageFile, "key">> {
  if (item.type === "user_message" || item.type === "assistant_message") {
    const attachments = (item.attachments ?? []).map(({ id, name, mimeType }) => ({
      resource: { _tag: "attachment" as const, attachmentId: id },
      fileName: name,
      mimeType: copyMimeType(name) ?? mimeType,
    }));
    return item.type === "user_message"
      ? attachments
      : [...attachments, ...hostFiles(item.text, threadId, root)];
  }
  if (item.type !== "dynamic_tool") return [];
  const render = htmlRenderFromToolItem(item);
  const sentMessage = item.status === "completed" ? sentMessageFromToolItem(item) : undefined;
  return [
    ...(render === undefined
      ? []
      : [
          {
            resource: {
              _tag: "attachment" as const,
              attachmentId: render.attachmentId,
              disposition: "inline" as const,
            },
            fileName: "render.html",
            mimeType: HTML_MIME_TYPE,
          },
        ]),
    ...turnItemOutputImages(item).map((resource) => ({
      resource,
      fileName: "image",
      mimeType: null,
    })),
    ...(sentMessage === undefined ? [] : hostFiles(sentMessage, threadId, root)),
  ];
}

const hostFiles = (text: string, threadId: ThreadId, root: string | null) =>
  filePathsInMarkdown(text, root).map((path) => {
    const fileName = fileBasename(path);
    return {
      // The attachment disposition serves any file type; the others refuse source files.
      resource: {
        _tag: "media-file" as const,
        threadId,
        path,
        disposition: "attachment" as const,
      },
      fileName,
      mimeType: copyMimeType(fileName) ?? "application/octet-stream",
    };
  });

/** The files a thread page shows or names, newest message first and its attachments before the rest. */
export function savedFilesOfPage(
  {
    thread,
    visibleTurnItems,
  }: Pick<OrchestrationV2ThreadProjection, "thread" | "visibleTurnItems">,
  root: string | null,
): ReadonlyArray<PageFile> {
  const files = new Map<string, PageFile>();
  for (const { item } of [...visibleTurnItems].reverse()) {
    for (const file of resourcesOfItem(item, thread.id, root)) {
      const key = savedFileKey(file.resource, () => root);
      if (key !== null && !files.has(key)) files.set(key, { ...file, key });
    }
  }
  return [...files.values()];
}
