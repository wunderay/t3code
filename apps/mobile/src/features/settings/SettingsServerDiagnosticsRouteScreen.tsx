import { diskUsageLabels, diskUsageCopy } from "@t3tools/client-runtime/state/server";
import type { StaticScreenProps } from "@react-navigation/native";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  formatDiagnosticsDuration,
  formatProcessName,
  shouldShowResourceMonitorRetry,
} from "@t3tools/client-runtime/diagnostics";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthDiagnosticsReadScope, AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProcessDiagnosticsEntry, ServerProcessSignal } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { T, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SkeletonRows } from "../../components/ui/Loading";
import { useNowMinuteMs } from "../../lib/clock";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { PrivacySection } from "./PrivacySection";
import { SettingsError, useProviderEnvironment } from "./ProviderSettingsPage";
import {
  DIAGNOSTICS_HISTORY_WINDOWS,
  historyPeaks,
  historyWindowLabel,
  processSignalOutcome,
} from "./server-diagnostics";
import { TelemetryExportSection } from "./TelemetryExportSection";

const NUMBER_FORMAT = new Intl.NumberFormat();
// Lists on a phone show the head of what web shows in full tables.
const LIST_LIMIT = 10;

export function SettingsServerDiagnosticsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  // Signals and pending state belong to one environment, so a switch starts fresh.
  return (
    <ServerDiagnostics
      key={route.params.environmentId}
      environmentId={route.params.environmentId}
    />
  );
}

function ServerDiagnostics(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environmentId } = props;
  const { environment } = useProviderEnvironment(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthDiagnosticsReadScope);
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const [windowMs, setWindowMs] = useState<number>(DIAGNOSTICS_HISTORY_WINDOWS[1].windowMs);
  const window =
    DIAGNOSTICS_HISTORY_WINDOWS.find((option) => option.windowMs === windowMs) ??
    DIAGNOSTICS_HISTORY_WINDOWS[1];
  return (
    <SettingsScreen title={environment ? environment.label : gt`Diagnostics`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!environment ? (
          <Note>
            <T>Connect this environment to see its diagnostics.</T>
          </Note>
        ) : !canRead ? (
          <>
            <PrivacySection environment={environment} />
            <Note>
              {denied
                ? gt`This connection does not have access to diagnostics.`
                : gt`Checking diagnostics access…`}
            </Note>
          </>
        ) : (
          <>
            <PrivacySection environment={environment} />
            <View className="flex-row flex-wrap gap-2 px-2">
              {DIAGNOSTICS_HISTORY_WINDOWS.map((option) => (
                <HistoryWindowChip
                  key={option.windowMs}
                  windowMs={option.windowMs}
                  selected={option.windowMs === window.windowMs}
                  onSelect={setWindowMs}
                />
              ))}
            </View>
            <DiskUsageSection environmentId={environmentId} />
            <ResourceMonitorSection
              environmentId={environmentId}
              window={window}
              canMaintain={canMaintain}
            />
            <ProcessesSection environmentId={environmentId} canMaintain={canMaintain} />
            <ProcessHistorySection environmentId={environmentId} window={window} />
            <TraceSections environmentId={environmentId} />
            <TelemetryExportSection environment={environment} />
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function HistoryWindowChip(props: {
  readonly windowMs: number;
  readonly selected: boolean;
  readonly onSelect: (windowMs: number) => void;
}) {
  const messages = useMessages();
  return (
    <Chip
      size="small"
      label={historyWindowLabel(props.windowMs, messages)}
      selected={props.selected}
      onPress={() => props.onSelect(props.windowMs)}
    />
  );
}

function Note(props: { readonly children: ReactNode }) {
  return <Text className="px-2 text-base text-foreground-muted">{props.children}</Text>;
}

function Row(props: {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  /** Draws the divider above a row that follows another. */
  readonly separated?: boolean;
}) {
  return (
    <View className={props.separated ? "border-t border-border-subtle" : ""}>
      <ListRowLayout
        label={props.label}
        {...(props.description ? { description: props.description } : {})}
        {...(props.detail ? { detail: props.detail } : {})}
      />
    </View>
  );
}

function RefreshPill(props: {
  readonly label: string;
  readonly pending: boolean;
  readonly onPress: () => void;
}) {
  return (
    <ControlPill
      variant="pill"
      icon="arrow.clockwise"
      accessibilityLabel={props.label}
      disabled={props.pending}
      onPress={props.onPress}
    />
  );
}

function useReadAgo(readAt: DateTime.Utc | null | undefined) {
  const messages = useMessages();
  const now = useNowMinuteMs();
  return readAt ? formatCompactRelativeTime(DateTime.formatIso(readAt), messages, now) : null;
}

function ResourceMonitorSection(props: {
  readonly environmentId: EnvironmentId;
  readonly window: (typeof DIAGNOSTICS_HISTORY_WINDOWS)[number];
  /** Web restarts the monitor only for sessions that may maintain the environment. */
  readonly canMaintain: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props;
  const telemetry = useEnvironmentQuery(
    serverEnvironment.resourceTelemetry({ environmentId, input: {} }),
  );
  const history = useEnvironmentQuery(
    serverEnvironment.resourceTelemetryHistory({
      environmentId,
      input: { windowMs: props.window.windowMs, bucketMs: props.window.bucketMs },
    }),
  );
  const refreshHistory = useAtomRefresh(
    serverEnvironment.resourceTelemetryHistory({
      environmentId,
      input: { windowMs: props.window.windowMs, bucketMs: props.window.bucketMs },
    }),
  );
  const canRetry = useAtomValue(
    serverEnvironment.retryResourceTelemetry.permissionAtom(environmentId),
  );
  const retry = useAtomCommand(serverEnvironment.retryResourceTelemetry, { reportFailure: false });
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const snapshot = telemetry.data;
  const allT3 = snapshot?.groups.allT3;
  const ago = useReadAgo(snapshot?.readAt);
  const peaks = historyPeaks(history.data?.buckets ?? []);
  const needsRetry = shouldShowResourceMonitorRetry({
    nativeStatus: snapshot?.health.native.status ?? null,
    error: telemetry.error,
  });
  const lastError = snapshot ? Option.getOrNull(snapshot.health.native.lastError) : null;
  const restart = async () => {
    setRetrying(true);
    setError(null);
    const result = await retry({ environmentId, input: {} });
    setRetrying(false);
    if (result._tag === "Success") {
      telemetry.refresh();
      refreshHistory();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (errorDisplayMessage(failure, messages) ?? failure.message)
        : gt`The resource monitor retry failed.`,
    );
  };
  return (
    <SettingsSection
      title={gt`Resource monitor`}
      trailing={
        <RefreshPill
          label={gt`Refresh resource telemetry`}
          pending={telemetry.isPending}
          onPress={telemetry.refresh}
        />
      }
      footer={gt`Live counters for the server, providers, terminals, desktop processes and the monitor itself.`}
    >
      {snapshot && allT3 ? (
        <>
          <Row
            label={gt`T3 system footprint`}
            description={gt`${{ count: NUMBER_FORMAT.format(allT3.processCount) }} processes · ${{ memory: formatBytes(allT3.currentRssBytes) }}`}
            detail={`${allT3.currentCpuPercent.toFixed(1)}%`}
          />
          <Row
            separated
            label={gt`Monitor`}
            description={lastError ?? (ago ? gt`Last sample ${{ ago }} ago` : undefined) ?? ""}
            detail={snapshot.health.native.status}
          />
        </>
      ) : telemetry.error === null && telemetry.isPending ? (
        <SkeletonRows
          label={gt`Loading resource telemetry…`}
          rows={2}
          detail
          className="min-h-18"
        />
      ) : (
        <Row label={telemetry.error ?? gt`No resource telemetry yet.`} />
      )}
      {peaks ? (
        <Row
          separated
          label={gt`Busiest moment`}
          description={gt`Average CPU ${{ average: peaks.avgCpuPercent.toFixed(1) }}%, peak CPU ${{ peak: peaks.maxCpuPercent.toFixed(1) }}%`}
          detail={formatBytes(peaks.maxRssBytes)}
        />
      ) : null}
      {needsRetry ? (
        <View className="border-t border-border-subtle">
          <ListActionRow
            icon="arrow.clockwise"
            label={gt`Restart resource monitor`}
            loading={retrying}
            disabled={!canRetry || !props.canMaintain}
            onPress={() => void restart()}
          />
        </View>
      ) : null}
      <SettingsError message={error} />
    </SettingsSection>
  );
}

function ProcessesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly canMaintain: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props;
  const query = useEnvironmentQuery(
    serverEnvironment.processDiagnostics({ environmentId, input: {} }),
  );
  const canSignal = useAtomValue(serverEnvironment.signalProcess.permissionAtom(environmentId));
  const signalProcess = useAtomCommand(serverEnvironment.signalProcess, { reportFailure: false });
  const [signaling, setSignaling] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const data = query.data;
  const ago = useReadAgo(data?.readAt);
  const processError = data ? Option.getOrNull(data.error)?.message : null;

  const send = async (process: ServerProcessDiagnosticsEntry, signal: ServerProcessSignal) => {
    // The server rejects a pid whose start time no longer matches, so a process that exited
    // while the dialog was open is never signaled by mistake.
    if (!readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope)) return;
    setSignaling(process.pid);
    setMessage(null);
    const result = await signalProcess({
      environmentId,
      input: { pid: process.pid, startTimeMs: process.startTimeMs, signal },
    });
    setSignaling(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setMessage(
        failure instanceof Error
          ? (errorDisplayMessage(failure, messages) ?? failure.message)
          : gt`Failed to send ${{ signal }}.`,
      );
      return;
    }
    query.refresh();
    const outcome = processSignalOutcome(result.value);
    if (outcome.kind === "exited") {
      setMessage(gt`The process is not a child of the T3 Server. It might already have exited.`);
    } else if (outcome.kind === "failed") {
      setMessage(outcome.message ?? gt`Failed to send ${{ signal }}.`);
    }
  };
  const choose = (process: ServerProcessDiagnosticsEntry) => {
    const name = formatProcessName(process.command);
    Dialog.alert(
      gt`Stop ${{ name }}?`,
      gt`PID ${{ pid: process.pid }} · ${{ command: process.command }}`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Stop (${{ signal: "SIGINT" }})`, onPress: () => void send(process, "SIGINT") },
        {
          text: gt`Force stop (${{ signal: "SIGKILL" }})`,
          style: "destructive",
          onPress: () =>
            Dialog.confirm({
              title: gt`Send ${{ signal: "SIGKILL" }} to process ${{ pid: process.pid }}?`,
              message: gt`The process cannot handle or clean up after it.`,
              confirmText: gt`Force stop`,
              destructive: true,
              onConfirm: () => void send(process, "SIGKILL"),
            }),
        },
      ],
    );
  };
  const processes = data?.processes ?? [];
  return (
    <SettingsSection
      title={gt`Live processes`}
      trailing={
        <RefreshPill
          label={gt`Refresh process diagnostics`}
          pending={query.isPending}
          onPress={query.refresh}
        />
      }
      footer={
        props.canMaintain && canSignal
          ? gt`Tap a process to stop it.`
          : gt`This connection cannot stop processes.`
      }
    >
      {data ? (
        <Row
          label={gt`Child processes`}
          description={[
            gt`${{ memory: formatBytes(data.totalRssBytes) }} · server PID ${{ pid: data.serverPid }}`,
            ago ? gt`Checked ${{ ago }} ago` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          detail={`${NUMBER_FORMAT.format(data.processCount)} · ${data.totalCpuPercent.toFixed(1)}%`}
        />
      ) : null}
      {processError || query.error ? <SettingsError message={processError ?? query.error} /> : null}
      {processes.length === 0 ? (
        query.isPending && !data ? (
          <SkeletonRows label={gt`Loading live processes…`} rows={4} detail className="min-h-18" />
        ) : (
          <Row separated={data !== null} label={gt`No live descendant processes found.`} />
        )
      ) : (
        processes.map((process) => (
          <View key={process.pid} className="border-t border-border-subtle">
            <ListActionRow
              label={`${"  ".repeat(Math.min(process.depth, 4))}${formatProcessName(process.command)}`}
              description={gt`PID ${{ pid: process.pid }} · ${{ memory: formatBytes(process.rssBytes) }} · ${{ elapsed: process.elapsed }}`}
              detail={`${process.cpuPercent.toFixed(1)}%`}
              loading={signaling === process.pid}
              disabled={!props.canMaintain || !canSignal || signaling !== null}
              onPress={() => choose(process)}
            />
          </View>
        ))
      )}
      <SettingsError message={message} />
    </SettingsSection>
  );
}

function ProcessHistorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly window: (typeof DIAGNOSTICS_HISTORY_WINDOWS)[number];
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.processResourceHistory({
      environmentId: props.environmentId,
      input: { windowMs: props.window.windowMs, bucketMs: props.window.bucketMs },
    }),
  );
  const data = query.data;
  const historyError = data ? Option.getOrNull(data.error)?.message : null;
  const peaks = historyPeaks(data?.buckets ?? []);
  return (
    <SettingsSection
      title={gt`Resource history`}
      footer={gt`The server samples processes only while diagnostics are open, and forgets them when it restarts.`}
    >
      {peaks ? (
        <Row
          label={gt`Server and its processes`}
          description={gt`Average CPU ${{ average: peaks.avgCpuPercent.toFixed(1) }}%, peak CPU ${{ peak: peaks.maxCpuPercent.toFixed(1) }}%`}
          detail={formatBytes(peaks.maxRssBytes)}
        />
      ) : null}
      {historyError || query.error ? <SettingsError message={historyError ?? query.error} /> : null}
      {(data?.topProcesses ?? []).length === 0 ? (
        query.isPending && !data ? (
          <SkeletonRows
            label={gt`Collecting process resource samples…`}
            detail
            className="min-h-18"
          />
        ) : (
          <Row
            separated={peaks !== null}
            label={gt`No process resource samples found for this window.`}
          />
        )
      ) : (
        data!.topProcesses
          .slice(0, LIST_LIMIT)
          .map((process, index) => (
            <Row
              key={process.processKey}
              separated={index > 0 || peaks !== null}
              label={formatProcessName(process.command)}
              description={gt`Average ${{ average: process.avgCpuPercent.toFixed(1) }}%, peak ${{ peak: process.maxCpuPercent.toFixed(1) }}% · PID ${{ pid: process.pid }}`}
              detail={formatBytes(process.maxRssBytes)}
            />
          ))
      )}
    </SettingsSection>
  );
}

function TraceSections(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const now = useNowMinuteMs();
  const query = useEnvironmentQuery(
    serverEnvironment.traceDiagnostics({ environmentId: props.environmentId, input: {} }),
  );
  const data = query.data;
  const traceError = data ? Option.getOrNull(data.error) : null;
  const partial = data ? Option.getOrElse(data.partialFailure, () => false) : false;
  const loading = query.isPending && !data;
  const ended = (at: DateTime.Utc) =>
    formatCompactRelativeTime(DateTime.formatIso(at), messages, now);
  // Without data, a failed load says why instead of reading as empty.
  const empty = (loadingLabel: string, emptyLabel: string) =>
    loading ? (
      <SkeletonRows label={loadingLabel} detail className="min-h-18" />
    ) : (
      <Row label={data ? emptyLabel : (query.error ?? emptyLabel)} />
    );
  return (
    <>
      <SettingsSection
        title={gt`Trace diagnostics`}
        trailing={
          <RefreshPill
            label={gt`Refresh trace diagnostics`}
            pending={query.isPending}
            onPress={query.refresh}
          />
        }
      >
        {data ? (
          <>
            <Row label={gt`Spans`} detail={NUMBER_FORMAT.format(data.recordCount)} />
            <Row separated label={gt`Failures`} detail={NUMBER_FORMAT.format(data.failureCount)} />
            <Row
              separated
              label={gt`Slow spans`}
              description={gt`${{ duration: formatDiagnosticsDuration(data.slowSpanThresholdMs) }} or longer`}
              detail={NUMBER_FORMAT.format(data.slowSpanCount)}
            />
            <Row
              separated
              label={gt`Parse errors`}
              detail={NUMBER_FORMAT.format(data.parseErrorCount)}
            />
          </>
        ) : (
          empty(gt`Loading trace diagnostics…`, gt`No trace diagnostics yet.`)
        )}
        {traceError ? (
          <SettingsError
            message={
              partial
                ? gt`Some trace files could not be read, so diagnostics may be incomplete. ${{ message: traceError.message }}`
                : traceError.message
            }
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title={gt`Latest failures`}>
        {data && data.latestFailures.length > 0
          ? data.latestFailures
              .slice(0, LIST_LIMIT)
              .map((failure, index) => (
                <Row
                  separated={index > 0}
                  key={`${failure.traceId}:${failure.spanId}`}
                  label={failure.name}
                  description={failure.cause}
                  detail={`${formatDiagnosticsDuration(failure.durationMs)} · ${ended(failure.endedAt)}`}
                />
              ))
          : empty(gt`Loading failures…`, gt`No failed spans found.`)}
      </SettingsSection>
      <SettingsSection title={gt`Most common failures`}>
        {data && data.commonFailures.length > 0
          ? data.commonFailures
              .slice(0, LIST_LIMIT)
              .map((failure, index) => (
                <Row
                  separated={index > 0}
                  key={`${failure.name}:${failure.cause}`}
                  label={failure.name}
                  description={failure.cause}
                  detail={`${NUMBER_FORMAT.format(failure.count)} · ${ended(failure.lastSeenAt)}`}
                />
              ))
          : empty(gt`Loading failure groups…`, gt`No repeated failures found.`)}
      </SettingsSection>
      <SettingsSection title={gt`Slowest spans`}>
        {data && data.slowestSpans.length > 0
          ? data.slowestSpans
              .slice(0, LIST_LIMIT)
              .map((span, index) => (
                <Row
                  separated={index > 0}
                  key={`${span.traceId}:${span.spanId}`}
                  label={span.name}
                  description={span.traceId}
                  detail={`${formatDiagnosticsDuration(span.durationMs)} · ${ended(span.endedAt)}`}
                />
              ))
          : empty(gt`Loading slow spans…`, gt`No spans found.`)}
      </SettingsSection>
      <SettingsSection title={gt`Span logs`}>
        {data && data.latestWarningAndErrorLogs.length > 0
          ? data.latestWarningAndErrorLogs
              .slice(0, LIST_LIMIT)
              .map((event, index) => (
                <Row
                  separated={index > 0}
                  key={`${event.traceId}:${event.spanId}:${DateTime.formatIso(event.seenAt)}:${event.message}`}
                  label={event.spanName}
                  description={event.message}
                  detail={`${event.level} · ${ended(event.seenAt)}`}
                />
              ))
          : empty(gt`Loading recent logs…`, gt`No warnings or errors found.`)}
      </SettingsSection>
      <SettingsSection title={gt`Top span names`}>
        {data && data.topSpansByCount.length > 0
          ? data.topSpansByCount
              .slice(0, LIST_LIMIT)
              .map((span, index) => (
                <Row
                  separated={index > 0}
                  key={span.name}
                  label={span.name}
                  description={gt`${{ failures: NUMBER_FORMAT.format(span.failureCount) }} failures · average ${{ average: formatDiagnosticsDuration(span.averageDurationMs) }}, max ${{ max: formatDiagnosticsDuration(span.maxDurationMs) }}`}
                  detail={NUMBER_FORMAT.format(span.count)}
                />
              ))
          : empty(gt`Loading span names…`, gt`No spans found.`)}
      </SettingsSection>
    </>
  );
}

function DiskUsageSection({ environmentId }: { environmentId: EnvironmentId }) {
  const m = useMessages();
  const [scan, setScan] = useState(false);
  const disk = useEnvironmentQuery(
    scan ? serverEnvironment.diskUsage({ environmentId, input: {} }) : null,
  );
  return (
    <SettingsSection title={m(diskUsageCopy.title)} footer={m(diskUsageCopy.description)}>
      <ListActionRow
        icon="arrow.clockwise"
        label={m(disk.isPending ? diskUsageCopy.scanning : diskUsageCopy.scan)}
        disabled={disk.isPending}
        onPress={() => (scan ? disk.refresh() : setScan(true))}
      />
      {disk.error ? <Text className="p-3">{disk.error}</Text> : null}
      {disk.data ? (
        <View className="gap-3 p-4">
          <Text className="font-t3-medium">
            {m(diskUsageCopy.total)} · {formatBytes(disk.data.totalBytes)}
          </Text>
          {disk.data.groups.map((group) => (
            <View key={group.category} className="gap-1">
              <Text>
                {m(diskUsageLabels[group.category])} · {formatBytes(group.bytes)}
              </Text>
              {group.category === "database" && disk.data?.agentBytes != null ? (
                <Text textRole="footnote">
                  {m(diskUsageCopy.agent)} · {formatBytes(disk.data.agentBytes)}
                </Text>
              ) : null}
              {group.entries.map((entry) => (
                <Text
                  selectable
                  key={entry.path}
                  textRole="footnote"
                  className="text-foreground-muted"
                >
                  {entry.path} · {formatBytes(entry.bytes)}
                </Text>
              ))}
            </View>
          ))}
          {disk.data.partial ? <Text>{m(diskUsageCopy.partial)}</Text> : null}
        </View>
      ) : null}
    </SettingsSection>
  );
}
