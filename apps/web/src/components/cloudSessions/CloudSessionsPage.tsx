import { SkeletonRows } from "../LoadingGhosts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  CloudSession,
  CloudSessionCloud,
  CloudSessionStatus,
} from "@t3tools/contracts/cloudSession";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CloudIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { Textarea } from "~/components/ui/textarea";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects } from "~/state/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

const CLOUD_DRIVER = { claude: "claudeAgent", codex: "codex" } as const;
const STATUS_VARIANT = {
  running: "info",
  finished: "success",
  failed: "error",
  archived: "secondary",
  unknown: "outline",
} as const satisfies Record<CloudSessionStatus, string>;
const AMBIENT = "ambient";

const resumeCommand = (session: CloudSession) =>
  session.cloud === "claude"
    ? `claude --cloud ${session.id}`
    : `codex resume --cloud ${session.id}`;

export function CloudSessionsPage() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? (
    <SidebarInset className="flex h-dvh items-center justify-center">
      <p className="text-sm text-muted-foreground">
        <T>Connect to a T3 Code server to use cloud sessions.</T>
      </p>
    </SidebarInset>
  ) : (
    <CloudSessions environmentId={environmentId} />
  );
}

/** What stands in for the list: rows until it is known, and nothing for an error, which has its own line. */
export function NoCloudSessions({
  query,
}: {
  readonly query: { data: unknown; error: string | null; isPending: boolean };
}) {
  const gt = useGT();
  if (query.data === null) {
    return query.isPending && query.error === null ? (
      <SkeletonRows
        label={gt`Loading cloud sessions…`}
        detail
        className="divide-y divide-border rounded-lg border border-border"
        rowClassName="px-3 py-2.5"
      />
    ) : null;
  }
  return (
    <p className="px-1 text-sm text-muted-foreground">
      <T>No cloud sessions yet.</T>
    </p>
  );
}

function CloudSessions({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const sessionsQuery = useEnvironmentQuery(
    connected ? serverEnvironment.cloudSessionsLive({ environmentId, input: {} }) : null,
  );
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const canOperate = useAtomValue(
    serverEnvironment.startCloudSession.permissionAtom(environmentId),
  );
  const startSession = useAtomCommand(serverEnvironment.startCloudSession, {
    label: "cloud session start",
    reportFailure: false,
  });
  const refreshSessions = useAtomCommand(serverEnvironment.refreshCloudSessions, {
    label: "cloud sessions refresh",
  });
  const forgetSession = useAtomCommand(serverEnvironment.forgetCloudSession, {
    label: "cloud session forget",
  });

  const [cloud, setCloud] = useState<CloudSessionCloud>("claude");
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [instance, setInstance] = useState<string>(AMBIENT);
  const [prompt, setPrompt] = useState("");
  const [environmentField, setEnvironmentField] = useState("");
  const [model, setModel] = useState("");
  const [starting, setStarting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const project = projects.find((item) => item.id === projectId) ?? projects[0];
  const instances = providers.filter((provider) => provider.driver === CLOUD_DRIVER[cloud]);
  const sessions = sessionsQuery.data?.sessions ?? [];
  const ready = project !== undefined && prompt.trim().length > 0;

  const reportFailure = (title: string, error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      }),
    );

  const start = async () => {
    if (!ready || project === undefined) return;
    setStarting(true);
    const result = await startSession({
      environmentId,
      input: {
        cloud,
        projectId: project.id,
        prompt: prompt.trim(),
        ...(instance === AMBIENT ? {} : { providerInstanceId: instance as ProviderInstanceId }),
        ...(cloud === "codex" && environmentField.trim()
          ? { environment: environmentField.trim() }
          : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
      },
    });
    setStarting(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        reportFailure(gt`Could not start the cloud session`, squashAtomCommandFailure(result));
      return;
    }
    setPrompt("");
  };

  const refresh = async () => {
    setRefreshing(true);
    await refreshSessions({ environmentId, input: {} });
    setRefreshing(false);
  };

  const copy = (text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => toastManager.add({ type: "success", title: gt`Copied ${{ command: text }}` }));
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("cloud-sessions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Cloud sessions breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Cloud sessions</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <Button
            variant="ghost"
            size="icon"
            className="[-webkit-app-region:no-drag]"
            aria-label={gt`Refresh cloud sessions`}
            disabled={!connected || refreshing}
            onClick={() => void refresh()}
          >
            <RefreshIcon refreshing={refreshing} />
          </Button>
        </WorkspacePageHeader>

        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="readable" className="min-h-full gap-6">
            <section className="flex flex-col gap-3 rounded-lg border border-border p-4">
              <h2 className="text-sm font-medium">
                <T>Start a cloud session</T>
              </h2>
              <p className="text-xs text-muted-foreground">
                <T>
                  Start a standalone session on a pushed branch using your provider quota. To let a
                  local thread delegate work, enable cloud offload in Settings → Threads. Select a
                  linked session below to continue its conversation in T3 Code.
                </T>
              </p>
              <div className="flex flex-wrap gap-2">
                <Select
                  value={cloud}
                  onValueChange={(value) => {
                    setCloud(value as CloudSessionCloud);
                    setInstance(AMBIENT);
                  }}
                >
                  <SelectTrigger size="sm" className="w-44" aria-label={gt`Cloud`}>
                    <SelectValue>
                      {cloud === "claude" ? gt`Claude Code cloud` : gt`Codex cloud`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="claude">{gt`Claude Code cloud`}</SelectItem>
                    <SelectItem value="codex">{gt`Codex cloud`}</SelectItem>
                  </SelectPopup>
                </Select>
                <Select
                  value={project?.id ?? ""}
                  onValueChange={(value) => setProjectId(value as ProjectId)}
                >
                  <SelectTrigger size="sm" className="w-56" aria-label={gt`Project`}>
                    <SelectValue>{project?.title ?? gt`No project`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Select value={instance} onValueChange={(value) => setInstance(String(value))}>
                  <SelectTrigger size="sm" className="w-48" aria-label={gt`Account`}>
                    <SelectValue>
                      {instance === AMBIENT
                        ? gt`Default sign-in`
                        : (instances.find((item) => item.instanceId === instance)?.displayName ??
                          instance)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={AMBIENT}>{gt`Default sign-in`}</SelectItem>
                    {instances.map((item) => (
                      <SelectItem key={item.instanceId} value={item.instanceId}>
                        {item.displayName ?? item.instanceId}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="flex flex-wrap gap-2">
                {cloud === "codex" ? (
                  <Input
                    className="w-64"
                    size="sm"
                    value={environmentField}
                    onChange={(event) => setEnvironmentField(event.target.value)}
                    placeholder={gt`Codex environment id (optional)`}
                    aria-label={gt`Codex environment id`}
                  />
                ) : null}
                <Input
                  className="w-64"
                  size="sm"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder={gt`Model (default if empty)`}
                  aria-label={gt`Model`}
                />
              </div>
              <Textarea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={gt`What should the cloud session do?`}
                aria-label={gt`Task`}
                rows={4}
              />
              <div className="flex justify-end">
                <Button disabled={!ready || !canOperate || starting} onClick={() => void start()}>
                  <CloudIcon />
                  {starting ? <T>Starting…</T> : <T>Start</T>}
                </Button>
              </div>
            </section>

            <section className="flex flex-col gap-2">
              {sessionsQuery.error ? (
                <p className="text-xs text-destructive-foreground">{sessionsQuery.error}</p>
              ) : null}
              {sessions.length === 0 ? (
                <NoCloudSessions query={sessionsQuery} />
              ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                  {sessions.map((session) => (
                    <li
                      key={`${session.cloud}:${session.id}`}
                      className="flex items-start gap-3 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <div className="flex min-w-0 items-center gap-2">
                          {session.threadId ? (
                            <Link
                              to="/$environmentId/$threadId"
                              params={{ environmentId, threadId: session.threadId }}
                              className="truncate text-sm font-medium hover:underline"
                            >
                              {session.title}
                            </Link>
                          ) : (
                            <span className="truncate text-sm">{session.title}</span>
                          )}
                          <Badge size="sm" variant={STATUS_VARIANT[session.status]}>
                            {statusLabel(session.status, gt)}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                          <span>
                            {session.cloud === "claude" ? gt`Claude Code cloud` : gt`Codex cloud`}
                          </span>
                          {session.providerInstanceId ? (
                            <span>
                              {providers.find(
                                (item) => item.instanceId === session.providerInstanceId,
                              )?.displayName ?? session.providerInstanceId}
                            </span>
                          ) : null}
                          {session.updatedAt ? (
                            <span>{new Date(session.updatedAt).toLocaleString()}</span>
                          ) : null}
                        </div>
                        {session.problem ? (
                          <span className="text-xs text-warning-foreground">{session.problem}</span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {session.url ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={gt`Open in the browser`}
                            render={<a href={session.url} target="_blank" rel="noreferrer" />}
                          >
                            <ExternalLinkIcon />
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={gt`Copy the command to resume this cloud session`}
                          disabled={!/^[a-z0-9][a-z0-9_-]*$/i.test(session.id)}
                          onClick={() => copy(resumeCommand(session))}
                        >
                          <CopyIcon />
                        </Button>
                        <Button
                          variant="ghost-muted"
                          size="compact"
                          disabled={!canOperate}
                          onClick={() =>
                            void forgetSession({
                              environmentId,
                              input: { cloud: session.cloud, id: session.id },
                            })
                          }
                        >
                          <T>Forget</T>
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

function statusLabel(status: CloudSessionStatus, gt: ReturnType<typeof useGT>) {
  switch (status) {
    case "running":
      return gt`Running`;
    case "finished":
      return gt`Finished`;
    case "failed":
      return gt`Failed`;
    case "archived":
      return gt`Archived`;
    case "unknown":
      return gt`Unknown`;
  }
}
