import {
  amountOrNone,
  coordinatorAmountText,
  wholeOrNone,
} from "@t3tools/client-runtime/state/coordinator";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  COORDINATOR_PERMISSION_CATEGORIES,
  type CoordinatorBoard,
  type CoordinatorCommand,
  type CoordinatorDangerRule,
} from "@t3tools/contracts/coordinator";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { LoadingLine } from "../../components/ui/Loading";
import { uuidv4 } from "../../lib/uuid";
import { coordinatorEnvironment } from "../../state/coordinator";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";

type Controls = {
  readonly disabled: boolean;
  readonly send: (command: CoordinatorCommand) => Promise<boolean>;
};
const LIMITS = [
  ["inFlight", msg("Work in flight at once")],
  ["perLogin", msg("Work per login at once")],
  ["localSlots", msg("Threads on this machine at once")],
] as const;

function Budget({
  projectId,
  board,
  disabled,
  send,
}: Controls & { readonly projectId: string; readonly board: CoordinatorBoard }) {
  const gt = useGT();
  const [draft, setDraft] = useState<{ usd?: string; hours?: string }>({});
  const cap = board.budgets.find((item) => item.projectId === projectId);
  const today = board.today.find((item) => item.projectId === projectId);
  const usd = draft.usd ?? coordinatorAmountText(cap?.micros ?? null, 1e6);
  const hours = draft.hours ?? coordinatorAmountText(cap?.seconds ?? null, 3600);
  const micros = amountOrNone(usd, 1e6);
  const seconds = amountOrNone(hours, 3600);
  return (
    <>
      <Text className="text-sm text-foreground-muted">{gt`Today: ${{ cost: formatUsd((today?.micros ?? 0) / 1e6) }}, ${{ hours: ((today?.seconds ?? 0) / 3600).toFixed(1) }} h`}</Text>
      <View className="flex-row gap-2">
        {(
          [
            ["usd", gt`Use, US dollars`, usd],
            ["hours", gt`Time worked, hours`, hours],
          ] as const
        ).map(([key, label, value]) => (
          <View key={key} className="flex-1 gap-1">
            <Text>{label}</Text>
            <TextInput
              accessibilityLabel={label}
              value={value}
              inputMode="decimal"
              editable={!disabled}
              onChangeText={(text) => setDraft({ ...draft, [key]: text })}
            />
          </View>
        ))}
      </View>
      <Button
        label={gt`Save budget`}
        disabled={disabled || micros === undefined || seconds === undefined}
        onPress={async () => {
          if (
            micros !== undefined &&
            seconds !== undefined &&
            (await send({ type: "board.budget", target: { projectId }, cap: { micros, seconds } }))
          )
            setDraft({});
        }}
      />
    </>
  );
}

function DangerList({
  rules,
  disabled,
  send,
}: Controls & { readonly rules: readonly CoordinatorDangerRule[] }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [category, setCategory] = useState("*");
  const [pattern, setPattern] = useState("");
  const [when, setWhen] = useState<CoordinatorDangerRule["when"]>(null);
  const words = pattern.split(/\s+/).filter(Boolean);
  return (
    <>
      <Button label={gt`Danger list · ${{ count: rules.length }}`} onPress={() => setOpen(!open)} />
      {open && (
        <>
          <Text className="text-sm text-foreground-muted">
            <T>
              What a delegated thread asks for that always comes to you, whatever its grant. A rule
              matches its kind of request, its words in this order in a command or one of them in a
              path (* matches anything), and its condition.
            </T>
          </Text>
          <TextInput
            accessibilityLabel={gt`Label`}
            placeholder={gt`Label`}
            value={label}
            maxLength={80}
            editable={!disabled}
            onChangeText={setLabel}
          />
          <Text>
            <T>Kind of request</T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {COORDINATOR_PERMISSION_CATEGORIES.map((kind) => (
              <Chip
                key={kind}
                label={kind === "*" ? gt({ context: "any kind of request" })`Any` : kind}
                selected={category === kind}
                onPress={() => setCategory(kind)}
                disabled={disabled}
              />
            ))}
          </View>
          <TextInput
            accessibilityLabel={gt`Words`}
            placeholder={gt`Words`}
            autoCorrect={false}
            autoCapitalize="none"
            value={pattern}
            editable={!disabled}
            onChangeText={setPattern}
          />
          <Text>
            <T>Condition</T>
          </Text>
          {(
            [
              [null, gt({ context: "any condition" })`Any`],
              ["outside-workspace", gt`Reaching outside the worktree`],
              ["delete-outside-grant", gt`Deleting outside the delete list`],
            ] as const
          ).map(([value, title]) => (
            <Button
              key={value ?? "*"}
              label={title}
              tone={when === value ? "primary" : "secondary"}
              disabled={disabled}
              onPress={() => setWhen(value)}
            />
          ))}
          <Button
            label={gt`Add rule`}
            disabled={disabled || !label.trim() || (category === "*" && !words.length && !when)}
            onPress={async () => {
              if (
                await send({
                  type: "danger.set",
                  rules: [...rules, { id: uuidv4(), label: label.trim(), category, words, when }],
                })
              ) {
                setLabel("");
                setCategory("*");
                setPattern("");
                setWhen(null);
              }
            }}
          />
          <Button
            label={gt`Reset to the shipped list…`}
            disabled={disabled}
            onPress={() =>
              Dialog.confirm({
                title: gt`Reset the danger list?`,
                message: gt`Your changes to the list go, and the list T3 Code ships comes back, with whatever later versions add to it.`,
                confirmText: gt`Reset the list`,
                destructive: true,
                onConfirm: () => void send({ type: "danger.reset" }),
              })
            }
          />
          {rules.map((rule) => (
            <View key={rule.id} className="flex-row items-center gap-2">
              <View className="flex-1">
                <Text>{rule.label}</Text>
                <Text className="text-xs text-foreground-muted">
                  {[rule.category ?? "*", rule.words?.join(" "), rule.when]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
              <Button
                size="compact"
                label={gt`Remove`}
                disabled={disabled}
                onPress={() =>
                  Dialog.confirm({
                    title: gt`Remove rule`,
                    message: rule.label,
                    confirmText: gt`Remove`,
                    destructive: true,
                    onConfirm: () =>
                      void send({
                        type: "danger.set",
                        rules: rules.filter((item) => item.id !== rule.id),
                      }),
                  })
                }
              />
            </View>
          ))}
        </>
      )}
    </>
  );
}

function Board({
  environmentId,
  disabled,
  send,
}: Controls & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(coordinatorEnvironment.board({ environmentId, input: {} }));
  const board = query.data;
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.archivedAt,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [weights, setWeights] = useState<{ use?: string; time?: string }>({});
  const [limits, setLimits] = useState<Partial<Record<keyof CoordinatorBoard["limits"], string>>>(
    {},
  );
  if (!board)
    return query.error ? <Text>{query.error}</Text> : <LoadingLine label={gt`Loading…`} />;
  const use = Number(weights.use ?? board.weights.use);
  const time = Number(weights.time ?? board.weights.time);
  const valid = Number.isFinite(use + time) && use >= 0 && time >= 0 && use + time > 0;
  const values = LIMITS.map(([key, label]) => {
    const value = limits[key] ?? String(board.limits[key] ?? "");
    return { key, label: m(label), value, limit: wholeOrNone(value) };
  });
  return (
    <View className="gap-3 rounded-xl border border-border-subtle p-3">
      <Text className="font-t3-medium">
        <T>How use weighs against time</T>
      </Text>
      <View className="flex-row gap-2">
        {(
          [
            ["use", gt({ context: "weight of use" })`Use`],
            ["time", gt({ context: "weight of time" })`Time`],
          ] as const
        ).map(([key, label]) => (
          <View key={key} className="flex-1 gap-1">
            <Text>{label}</Text>
            <TextInput
              accessibilityLabel={label}
              inputMode="decimal"
              editable={!disabled}
              value={weights[key] ?? String(board.weights[key])}
              onChangeText={(text) => setWeights({ ...weights, [key]: text })}
            />
          </View>
        ))}
      </View>
      <Button
        label={gt`Save weights`}
        disabled={disabled || !valid}
        onPress={async () => {
          if (await send({ type: "router.weights.set", weights: { use, time } })) setWeights({});
        }}
      />
      <Text className="font-t3-medium">
        <T>Limits</T>
      </Text>
      <Text className="text-sm text-foreground-muted">
        <T>
          None is set unless you set one: work is otherwise bounded by each login's remaining
          allowance and this machine's processors and memory. Leave a field blank for no limit.
        </T>
      </Text>
      {values.map(({ key, label, value }) => (
        <View key={key} className="gap-1">
          <Text>{label}</Text>
          <TextInput
            accessibilityLabel={label}
            inputMode="numeric"
            placeholder={gt`No limit`}
            editable={!disabled}
            value={value}
            onChangeText={(text) => setLimits({ ...limits, [key]: text })}
          />
        </View>
      ))}
      <Button
        label={gt`Save limits`}
        disabled={disabled || values.some((item) => item.limit === undefined)}
        onPress={async () => {
          const set = Object.fromEntries(
            values
              .filter((item) => typeof item.limit === "number")
              .map((item) => [item.key, item.limit]),
          );
          if (await send({ type: "board.limits", limits: set })) setLimits({});
        }}
      />
      {projects.length > 0 && (
        <>
          <Text className="font-t3-medium">
            <T>Daily budget per project</T>
          </Text>
          <Text className="text-sm text-foreground-muted">
            <T>
              At a cap nothing new starts in that project until the next day; reviews of work
              already done still run. Leave both blank for no budget; 0 means no new work in that
              project.
            </T>
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {projects.map((project) => (
              <Chip
                key={project.id}
                label={project.title}
                selected={selected === project.id}
                onPress={() => setSelected(project.id)}
              />
            ))}
          </View>
          {selected && projects.some((p) => p.id === selected) && (
            <Budget
              key={selected}
              projectId={selected}
              board={board}
              send={send}
              disabled={disabled}
            />
          )}
        </>
      )}
      {board.danger && <DangerList rules={board.danger} disabled={disabled} send={send} />}
      <Text className="font-t3-medium">{gt`Merged changes · ${{ count: board.merged.length }}`}</Text>
      {board.merged.map((item) => {
        const purpose = item.purpose ?? item.goalId;
        return (
          <View key={item.goalId} className="gap-1">
            <Text>
              {item.unreviewed !== 1
                ? purpose
                : item.head
                  ? gt`${{ purpose }} · merged by hand, not reviewed at ${{ commit: item.head.slice(0, 12) }}`
                  : gt`${{ purpose }} · merged by hand, not reviewed`}
            </Text>
            <Button
              label={gt`Revert…`}
              disabled={disabled}
              onPress={() =>
                Dialog.confirm({
                  title: gt`Revert this goal?`,
                  message: gt`This opens pull requests that take back “${{ purpose }}” and every merged change built on it, newest first. Undoing it means merging those changes again. The revert counts twice in the goal's cost.`,
                  confirmText: gt`Open revert pull requests`,
                  destructive: true,
                  onConfirm: () => void send({ type: "goal.revert", goalId: item.goalId }),
                })
              }
            />
          </View>
        );
      })}
      <Text className="font-t3-medium">{gt`Worktrees kept · ${{ count: board.kept.length }}`}</Text>
      {board.kept.map((item) => (
        <View key={item.threadId} className="gap-1">
          <Text selectable>{item.summary}</Text>
          <Button
            label={gt`Remove…`}
            disabled={disabled}
            onPress={() =>
              Dialog.confirm({
                title: gt`Remove this worktree?`,
                message: gt`${{ summary: item.summary }} Removing it deletes those files with it; they cannot be brought back.`,
                confirmText: gt`Remove with its files`,
                destructive: true,
                onConfirm: () =>
                  void send({
                    type: "worktree.remove",
                    threadId: item.threadId,
                    shown: item.summary,
                  }),
              })
            }
          />
        </View>
      ))}
      <Text className="font-t3-medium">{gt`Cloud runs to check · ${{ count: board.unresolved.length }}`}</Text>
      {board.unresolved.length > 0 && (
        <Text className="text-sm text-foreground-muted">
          <T>
            Nothing collects these and nothing has shown that they ended. Check each in its cloud,
            then say so here.
          </T>
        </Text>
      )}
      {board.unresolved.map((run) => (
        <View key={run.id} className="gap-1">
          <Text>
            {run.label} · {run.kind === "codex-cloud" ? gt`Codex cloud` : gt`Claude Code cloud`} ·{" "}
            {run.state}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {run.branchHead
              ? gt`${{ why: run.why }}. Branch ${{ branch: run.branch }}, last commit ${{ commit: run.branchHead.slice(0, 7) }}.`
              : gt`${{ why: run.why }}. Branch ${{ branch: run.branch }}.`}
          </Text>
          <Button
            label={gt`It has ended`}
            disabled={disabled}
            onPress={() =>
              void send({ type: "cloud.ended", assignmentId: run.assignmentId, id: run.id })
            }
          />
        </View>
      ))}
    </View>
  );
}

export function CoordinatorBoardSettings(
  props: Controls & { readonly environmentId: EnvironmentId },
) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        fullWidth={!open}
        label={open ? gt`Close` : gt`Weights, limits, budgets, danger list and cloud runs to check`}
        onPress={() => setOpen(!open)}
      />
      {open && <Board {...props} />}
    </>
  );
}
