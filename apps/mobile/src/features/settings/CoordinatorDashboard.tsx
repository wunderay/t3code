import { useAtomValue } from "@effect/atom-react";
import {
  coordinatorDashboard,
  coordinatorRowState,
  coordinatorThreadFacts,
  coordinatorDuration,
  coordinatorHostNow,
} from "@t3tools/client-runtime/state/coordinator";
import {
  coordinatorInText,
  type CoordinatorLabels,
  type CoordinatorSnapshot,
  type EnvironmentId,
} from "@t3tools/contracts";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { Button } from "../../components/ui/Button";
import { coordinatorEnvironment } from "../../state/coordinator";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

const CLOUD_PLACE = { "codex-cloud": "Codex cloud", "claude-cloud": "Claude Code cloud" } as const;

export function useCoordinatorDashboardEnabled(): boolean {
  const preferences = useAtomValue(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) && preferences.value.coordinatorDashboard === true;
}

/** This device's switch for the dashboard in the Coordinator's thread. */
export function CoordinatorDashboardSwitch({
  labels,
}: {
  readonly labels: typeof CoordinatorLabels.Type;
}) {
  const gt = useGT();
  const enabled = useCoordinatorDashboardEnabled();
  const save = useAtomCommand(saveMobilePreferences);
  return (
    <Button
      label={
        enabled
          ? gt`Hide the dashboard in ${{ coordinator: coordinatorInText(labels) }}'s thread on this device`
          : gt`Show the dashboard in ${{ coordinator: coordinatorInText(labels) }}'s thread on this device`
      }
      fullWidth
      onPress={() => void save({ coordinatorDashboard: !enabled })}
    />
  );
}

/** One measure against its cap, or against the largest of its kind; use and time stay apart. */
function Meter({
  label,
  value,
  cap,
  scale,
  format,
}: {
  readonly label: string;
  readonly value: number | null;
  readonly cap: number | null;
  readonly scale: number;
  readonly format: (value: number | null) => string;
}) {
  const gt = useGT();
  const of = cap ?? scale;
  const share = value === null || of <= 0 ? 0 : Math.min(1, value / of);
  return (
    <View className="min-w-0 flex-1 gap-1">
      <Text className="text-xs text-foreground-muted">
        {cap === null
          ? gt`${{ label }} ${{ value: format(value) }}`
          : gt`${{ label }} ${{ value: format(value) }} of ${{ cap: format(cap) }}`}
      </Text>
      <View className="h-1.5 overflow-hidden rounded-full bg-subtle">
        <View
          className={
            cap !== null && value !== null && value >= cap
              ? "h-full bg-danger"
              : "h-full bg-foreground-muted"
          }
          style={{ width: `${share * 100}%` }}
        />
      </View>
    </View>
  );
}

/** The Coordinator's work and who does it, above its chat; read only while shown. */
export function CoordinatorDashboard({
  environmentId,
  data,
}: {
  readonly environmentId: EnvironmentId;
  readonly data: CoordinatorSnapshot;
}) {
  const gt = useGT();
  const usd = (micros: number | null) => (micros === null ? gt`unknown` : formatUsd(micros / 1e6));
  const [open, setOpen] = useState(false);
  const {
    data: board,
    successResult,
    error,
  } = useEnvironmentQuery(open ? coordinatorEnvironment.board({ environmentId, input: {} }) : null);
  const clientNow = useNowMinuteMs();
  const now = board
    ? coordinatorHostNow(board.now, successResult?.timestamp ?? clientNow, clientNow)
    : clientNow;
  const shells = useThreadShells();
  const byThread = new Map(
    shells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id as string, shell]),
  );
  const dashboard = board
    ? coordinatorDashboard(
        data,
        board,
        (threadId) => {
          const shell = byThread.get(threadId);
          return shell ? coordinatorThreadFacts(shell) : undefined;
        },
        now,
      )
    : null;
  const useScale = Math.max(0, ...(dashboard?.goals.map((goal) => goal.use.micros ?? 0) ?? []));
  const timeScale = Math.max(0, ...(dashboard?.goals.map((goal) => goal.elapsed ?? 0) ?? []));
  return (
    <View className="border-b border-border-subtle">
      <Button label={open ? gt`Hide dashboard` : gt`Dashboard`} onPress={() => setOpen(!open)} />
      {open && (
        <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ padding: 12, gap: 12 }}>
          {!dashboard ? (
            <Text>{error ?? gt`Loading…`}</Text>
          ) : (
            <>
              <Text>
                {gt`${{ active: dashboard.work.length }} active · ${{ needsOwner: dashboard.needsOwner }} need you · ${{ settled: dashboard.settled }} settled`}
              </Text>
              {dashboard.goals.map((goal) => (
                <View key={goal.id} className="gap-1" style={{ paddingLeft: goal.depth * 12 }}>
                  <Text>
                    {goal.purpose} · {goal.merge?.owner ? gt`held for you` : goal.status}
                    {goal.reverts > 0 ? ` ${gt`· reverted`}` : ""}
                  </Text>
                  {goal.merge && (
                    <Text className="text-xs">
                      {goal.merge.owner
                        ? gt`Held for you: ${{ reason: goal.merge.reason }}`
                        : gt`Merge waiting: ${{ reason: goal.merge.reason }}`}
                    </Text>
                  )}
                  <View className="flex-row gap-3">
                    <Meter
                      label={gt`Cost in use`}
                      value={goal.use.micros}
                      cap={goal.cap.micros}
                      scale={useScale}
                      format={usd}
                    />
                    <Meter
                      label={gt`Cost in time`}
                      value={goal.elapsed === null ? null : goal.elapsed / 1_000}
                      cap={goal.cap.seconds}
                      scale={timeScale / 1_000}
                      format={coordinatorDuration}
                    />
                  </View>
                  {goal.repairs + goal.reverts > 0 && (
                    <Text className="text-xs">
                      {gt`Rework: ${{ repairs: goal.repairs }} repairs, ${{ reverts: goal.reverts }} reverts`}
                    </Text>
                  )}
                </View>
              ))}
              {dashboard.work.map((row) => (
                <View key={row.cardId} className="gap-0.5 border-t border-border-subtle pt-2">
                  <Text>{row.title}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {row.place === "local" ? gt`This machine` : CLOUD_PLACE[row.place]} ·{" "}
                    {coordinatorRowState(row)}
                    {row.since === null
                      ? ""
                      : ` · ${coordinatorDuration(Math.max(0, now - row.since) / 1_000)}`}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {[row.provider, row.model, row.login].filter(Boolean).join(" · ")}
                  </Text>
                  {row.cloud && (
                    <Text className="text-xs text-foreground-muted">
                      {row.cloud.movedAt === null
                        ? gt`No commit on its branch yet`
                        : gt`Last commit ${{ duration: coordinatorDuration((now - row.cloud.movedAt) / 1_000) }} ago`}
                    </Text>
                  )}
                  <Text className="text-xs text-foreground-muted">
                    {gt`Spent ${{ cost: usd(row.use.micros) }} · worked ${{ duration: coordinatorDuration(row.use.seconds) }}`}
                  </Text>
                  {row.pullRequest && (
                    <Text
                      className="text-xs"
                      onPress={() => void Linking.openURL(row.pullRequest!.url)}
                    >
                      {gt`Pull request #${{ number: row.pullRequest.number }}`}
                    </Text>
                  )}
                  {row.waits.map((reason) => (
                    <Text key={reason} className="text-xs">
                      {gt`Waits for you: ${{ reason }}`}
                    </Text>
                  ))}
                </View>
              ))}
              {dashboard.reverted.map((goal) => (
                <Text key={goal.id} className="text-xs">
                  {gt`Reverted: ${{ purpose: goal.purpose }} · cost in use ${{ use: usd(goal.use) }} · cost in time ${{
                    time: coordinatorDuration(goal.elapsed === null ? null : goal.elapsed / 1_000),
                  }} (counted twice)`}
                </Text>
              ))}
              {dashboard.handMerged.map((goal) => (
                <Text key={goal.id} className="text-xs">
                  {goal.head
                    ? gt`${{ purpose: goal.purpose }}: merged by hand, not reviewed at ${{ head: goal.head.slice(0, 12) }}`
                    : gt`${{ purpose: goal.purpose }}: merged by hand, not reviewed`}
                </Text>
              ))}
              {dashboard.kept.map((item) => (
                <Text key={item.threadId} className="text-xs text-foreground-muted">
                  {item.summary}
                </Text>
              ))}
              {dashboard.unresolved.length > 0 && (
                <Text className="text-xs">
                  {gt`${plural(
                    { count: dashboard.unresolved.length },
                    {
                      one: part`${{ count: dashboard.unresolved.length }} cloud run`,
                      other: part`${{ count: dashboard.unresolved.length }} cloud runs`,
                    },
                  )} may still be running. Check them in ${{ coordinator: coordinatorInText(data.configuration.labels) }}'s settings on web or desktop.`}
                </Text>
              )}
              {dashboard.projects.map((project) => (
                <View key={project.id} className="gap-1">
                  <Text>{gt`${{ project: project.title }}: spent today against its budget`}</Text>
                  <View className="flex-row gap-3">
                    <Meter
                      label={gt`Spent`}
                      value={project.today.micros}
                      cap={project.cap.micros}
                      scale={project.today.micros}
                      format={usd}
                    />
                    <Meter
                      label={gt`Worked`}
                      value={project.today.seconds}
                      cap={project.cap.seconds}
                      scale={project.today.seconds}
                      format={coordinatorDuration}
                    />
                  </View>
                </View>
              ))}
            </>
          )}
        </ScrollView>
      )}
    </View>
  );
}
