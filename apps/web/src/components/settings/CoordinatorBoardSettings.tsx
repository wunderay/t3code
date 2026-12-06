import { useAtomValue } from "@effect/atom-react";
import {
  COORDINATOR_PERMISSION_CATEGORIES,
  coordinatorInText,
  type CoordinatorBoard,
  type CoordinatorLabels,
  type CoordinatorCommand,
  type EnvironmentId,
} from "@t3tools/contracts";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { coordinatorEnvironment } from "../../state/coordinator";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

type Limits = CoordinatorBoard["limits"];
const LIMITS: ReadonlyArray<readonly [keyof Limits, string]> = [
  ["inFlight", msg("Work in flight at once")],
  ["perLogin", msg("Work per login at once")],
  ["localSlots", msg("Threads on this machine at once")],
];

/** Blank is "none"; anything else must be a whole number of at least one. */
const wholeOrNone = (text: string): number | null | undefined => {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 ? value : undefined;
};
/** Blank is no cap; 0 is a cap of nothing, so no new work; a negative or non-number is refused. */
export const amountOrNone = (text: string, unit: number): number | null | undefined => {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? Math.round(value * unit) : undefined;
};
const shown = (value: number | null, unit: number) => (value === null ? "" : String(value / unit));

/** The dashboard switch, which is this device's alone. */
export function CoordinatorDashboardSwitch({
  labels,
}: {
  readonly labels: typeof CoordinatorLabels.Type;
}) {
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.coordinatorDashboard);
  const thread = gt`${{ name: coordinatorInText(labels) }}'s thread`;
  return (
    <div className="flex items-center gap-3">
      <Switch
        aria-label={gt`Show a dashboard in ${{ thread }}`}
        checked={enabled}
        onCheckedChange={(checked) => {
          void updateClientSettings({ coordinatorDashboard: Boolean(checked) });
        }}
      />
      <span className="text-sm">
        <T>
          Show a dashboard of what is being worked on, and by whom, beside <Var>{thread}</Var> on
          this device
        </T>
      </span>
    </div>
  );
}

/** An owner action that is hard to undo: asked once more, with what it does, before it is sent. */
function ConfirmedAction({
  label,
  title,
  description,
  confirm,
  disabled,
  onConfirm,
}: {
  readonly label: string;
  readonly title: string;
  readonly description: ReactNode;
  readonly confirm: string;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              {confirm}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

const NO_RULE = { label: "", category: "*", words: "", when: "" };
const CONDITIONS = [
  ["", msg({ context: "any condition" })`Any`],
  ["outside-workspace", msg("Reaching outside the worktree")],
  ["delete-outside-grant", msg("Deleting outside the delete list")],
] as const;

/** What a delegated thread asks that always comes to the owner: theirs to edit. */
function DangerList({
  rules,
  disabled,
  send,
}: {
  readonly rules: NonNullable<CoordinatorBoard["danger"]>;
  readonly disabled: boolean;
  readonly send: (input: CoordinatorCommand) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState(NO_RULE);
  const words = draft.words.split(/\s+/).filter(Boolean);
  const valid =
    draft.label.trim() !== "" && (draft.category !== "*" || words.length > 0 || draft.when !== "");
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="mb-1 text-sm font-medium">
        {gt`Danger list · ${{ count: rules.length }}`}
      </legend>
      <p className="text-xs text-muted-foreground">
        <T>
          What a delegated thread asks for that always comes to you, whatever its grant. A rule
          matches its kind of request, its words in this order in a command or one of them in a path
          (* matches anything), and its condition.
        </T>
      </p>
      {rules.map((rule) => (
        <div key={rule.id} className="flex items-center justify-between gap-3 text-sm">
          <span className="min-w-0 break-words">
            {rule.label}
            <span className="block text-xs text-muted-foreground">
              {[rule.category ?? "*", rule.words?.join(" "), rule.when].filter(Boolean).join(" · ")}
            </span>
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void send({ type: "danger.set", rules: rules.filter((item) => item.id !== rule.id) });
            }}
          >
            <T>Remove</T>
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <T>Label</T>
          <Input
            value={draft.label}
            onChange={(event) => setDraft({ ...draft, label: event.target.value })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <T>Kind of request</T>
          <select
            className="block rounded border p-2"
            value={draft.category}
            onChange={(event) => setDraft({ ...draft, category: event.target.value })}
          >
            {COORDINATOR_PERMISSION_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category === "*" ? gt({ context: "any kind of request" })`Any` : category}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <T>Words</T>
          <Input
            // oxlint-disable-next-line t3code/no-untranslated-copy -- a command pattern
            placeholder="git push --force*"
            value={draft.words}
            onChange={(event) => setDraft({ ...draft, words: event.target.value })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <T>Condition</T>
          <select
            className="block rounded border p-2"
            value={draft.when}
            onChange={(event) => setDraft({ ...draft, when: event.target.value })}
          >
            {CONDITIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {m(label)}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          disabled={!valid}
          onClick={async () => {
            const added = await send({
              type: "danger.set",
              rules: [
                ...rules,
                {
                  id: randomUUID(),
                  label: draft.label.trim(),
                  category: draft.category,
                  words,
                  when: CONDITIONS.find(([value]) => value === draft.when)?.[0] || null,
                },
              ],
            });
            if (added) setDraft(NO_RULE);
          }}
        >
          <T>Add rule</T>
        </Button>
      </div>
      <ConfirmedAction
        label={gt`Reset to the shipped list…`}
        title={gt`Reset the danger list?`}
        description={gt`Your changes to the list go, and the list T3 Code ships comes back, with whatever later versions add to it.`}
        confirm={gt`Reset the list`}
        disabled={disabled}
        onConfirm={() => {
          void send({ type: "danger.reset" });
        }}
      />
    </fieldset>
  );
}

/** The danger rules to lift for one grant, read from the board only once the owner opens it. */
export function DangerLifts({
  environmentId,
  lifts,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly lifts: ReadonlyArray<string>;
  readonly onChange: (lifts: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">
        {gt`Danger list rules to lift for this grant · ${{ count: lifts.length }}`}
      </summary>
      {open && <DangerLiftList environmentId={environmentId} lifts={lifts} onChange={onChange} />}
    </details>
  );
}

function DangerLiftList({
  environmentId,
  lifts,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly lifts: ReadonlyArray<string>;
  readonly onChange: (lifts: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const { data: board, error } = useEnvironmentQuery(
    coordinatorEnvironment.board({ environmentId, input: {} }),
  );
  if (!board?.danger)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {error ?? gt`Loading the danger list…`}
      </p>
    );
  return (
    <div className="space-y-1 pt-2">
      {board.danger.map((rule) => (
        <div key={rule.id} className="flex items-center gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-describedby={rule.words ? `danger-words-${rule.id}` : undefined}
              checked={lifts.includes(rule.id)}
              onChange={(event) =>
                onChange(
                  event.target.checked ? [...lifts, rule.id] : lifts.filter((id) => id !== rule.id),
                )
              }
            />
            {rule.label}
          </label>
          {/* Many rules share a label (four ways to force push): the words tell them apart. */}
          {rule.words && (
            <code id={`danger-words-${rule.id}`} className="text-xs text-muted-foreground">
              {rule.words.join(" ")}
            </code>
          )}
        </div>
      ))}
    </div>
  );
}

/** The owner's controls, read from the board only while this panel is open. */
export function CoordinatorOwnerPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly disabled: boolean;
  /** Off, the board is empty and its controls wait for the switch. */
  readonly off: boolean;
  readonly labels: typeof CoordinatorLabels.Type;
}) {
  const [open, setOpen] = useState(false);
  const { off, labels, ...board } = props;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium">
        <T>Weights, limits, budgets, danger list and cloud runs to check</T>
      </summary>
      {open && (
        <div className="space-y-2 pt-3">
          {off && (
            <p role="status" className="text-xs text-muted-foreground">
              <T>
                <Var>{coordinatorInText(labels, true)}</Var> is off; these can be set once it is on.
              </T>
            </p>
          )}
          <CoordinatorBoardSettings {...board} disabled={board.disabled || off} />
        </div>
      )}
    </details>
  );
}

/** What only the owner sets: how use weighs against time, optional limits and daily budgets. */
function CoordinatorBoardSettings({
  environmentId,
  projects,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { data: board, error } = useEnvironmentQuery(
    coordinatorEnvironment.board({ environmentId, input: {} }),
  );
  const allowed = useAtomValue(coordinatorEnvironment.command.permissionAtom(environmentId));
  const execute = useAtomCommand(coordinatorEnvironment.command);
  const [weights, setWeights] = useState<{ use?: string; time?: string }>({});
  const [limits, setLimits] = useState<Partial<Record<keyof Limits, string>>>({});
  const [caps, setCaps] = useState<Record<string, { usd?: string; hours?: string }>>({});
  const [notice, setNotice] = useState<string | null>(null);
  if (!board)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {error ?? gt`Loading routing and budgets…`}
      </p>
    );
  const off = disabled || !allowed;
  const send = async (input: CoordinatorCommand) => {
    setNotice(null);
    const result = await execute({ environmentId, input });
    setNotice(result._tag === "Success" ? gt`Saved.` : gt`Could not save.`);
    return result._tag === "Success";
  };
  const use = Number(weights.use ?? board.weights.use);
  const time = Number(weights.time ?? board.weights.time);
  const weightsValid =
    Number.isFinite(use) && Number.isFinite(time) && use >= 0 && time >= 0 && use + time > 0;
  const limitValues = LIMITS.map(
    ([key]) =>
      [key, limits[key] === undefined ? board.limits[key] : wholeOrNone(limits[key])] as const,
  );
  const limitsValid = limitValues.every(([, value]) => value !== undefined);
  return (
    <div className="space-y-5">
      <fieldset disabled={off} className="space-y-2">
        <legend className="mb-1 text-sm font-medium">
          <T>How use weighs against time</T>
        </legend>
        <p className="text-xs text-muted-foreground">
          <T>
            Routing measures each candidate on what it uses and on how long it takes to be merged
            and done, kept apart; these weights say how much each counts.
          </T>
        </p>
        <div className="flex flex-wrap items-end gap-3">
          {(["use", "time"] as const).map((key) => (
            <label key={key} className="space-y-1 text-sm">
              {key === "use"
                ? gt({ context: "weight of use" })`Use`
                : gt({ context: "weight of time" })`Time`}
              <Input
                type="number"
                min={0}
                step="any"
                value={weights[key] ?? String(board.weights[key])}
                onChange={(event) => setWeights({ ...weights, [key]: event.target.value })}
              />
            </label>
          ))}
          <Button
            size="sm"
            disabled={off || !weightsValid}
            onClick={async () => {
              if (await send({ type: "router.weights.set", weights: { use, time } }))
                setWeights({});
            }}
          >
            <T>Save weights</T>
          </Button>
        </div>
      </fieldset>
      <fieldset disabled={off} className="space-y-2">
        <legend className="mb-1 text-sm font-medium">
          <T>Limits</T>
        </legend>
        <p className="text-xs text-muted-foreground">
          <T>
            None is set unless you set one: work is otherwise bounded by each login's remaining
            allowance and this machine's processors and memory. Leave a field blank for no limit.
          </T>
        </p>
        <div className="flex flex-wrap items-end gap-3">
          {LIMITS.map(([key, label]) => (
            <label key={key} className="space-y-1 text-sm">
              {m(label)}
              <Input
                type="number"
                min={1}
                step={1}
                placeholder={gt`No limit`}
                value={limits[key] ?? (board.limits[key] === null ? "" : String(board.limits[key]))}
                onChange={(event) => setLimits({ ...limits, [key]: event.target.value })}
              />
            </label>
          ))}
          <Button
            size="sm"
            disabled={off || !limitsValid}
            onClick={async () => {
              const set = Object.fromEntries(
                limitValues.filter(([, value]) => typeof value === "number"),
              );
              if (await send({ type: "board.limits", limits: set })) setLimits({});
            }}
          >
            <T>Save limits</T>
          </Button>
        </div>
      </fieldset>
      <fieldset disabled={off} className="space-y-2">
        <legend className="mb-1 text-sm font-medium">
          <T>Daily budget per project</T>
        </legend>
        <p className="text-xs text-muted-foreground">
          <T>
            At a cap nothing new starts in that project until the next day; reviews of work already
            done still run. Leave both blank for no budget; 0 means no new work in that project.
          </T>
        </p>
        {projects.length === 0 && (
          <p className="text-sm text-muted-foreground">
            <T>No projects.</T>
          </p>
        )}
        {projects.map((project) => {
          const cap = board.budgets.find((row) => row.projectId === project.id);
          const today = board.today.find((row) => row.projectId === project.id);
          const draft = caps[project.id] ?? {};
          const micros = amountOrNone(draft.usd ?? shown(cap?.micros ?? null, 1e6), 1e6);
          const seconds = amountOrNone(draft.hours ?? shown(cap?.seconds ?? null, 3600), 3600);
          return (
            <div
              key={project.id}
              className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end sm:gap-3"
            >
              <span className="min-w-0 text-sm sm:truncate">
                {project.title}
                <span className="block text-xs text-muted-foreground">
                  {gt`Today: ${{ cost: formatUsd((today?.micros ?? 0) / 1e6) }}, ${{ hours: ((today?.seconds ?? 0) / 3600).toFixed(1) }} h`}
                </span>
              </span>
              <label className="space-y-1 text-sm">
                <T>Use, US dollars</T>
                <Input
                  type="number"
                  min={0}
                  step="any"
                  placeholder={gt`None`}
                  value={draft.usd ?? shown(cap?.micros ?? null, 1e6)}
                  onChange={(event) =>
                    setCaps({ ...caps, [project.id]: { ...draft, usd: event.target.value } })
                  }
                />
              </label>
              <label className="space-y-1 text-sm">
                <T>Time worked, hours</T>
                <Input
                  type="number"
                  min={0}
                  step="any"
                  placeholder={gt`None`}
                  value={draft.hours ?? shown(cap?.seconds ?? null, 3600)}
                  onChange={(event) =>
                    setCaps({ ...caps, [project.id]: { ...draft, hours: event.target.value } })
                  }
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={off || micros === undefined || seconds === undefined}
                onClick={async () => {
                  if (micros === undefined || seconds === undefined) return;
                  if (
                    await send({
                      type: "board.budget",
                      target: { projectId: project.id },
                      cap: { micros, seconds },
                    })
                  ) {
                    setCaps(
                      Object.fromEntries(Object.entries(caps).filter(([id]) => id !== project.id)),
                    );
                  }
                }}
              >
                <T>Save budget</T>
              </Button>
              {(micros === undefined || seconds === undefined) && (
                <p role="alert" className="text-xs text-destructive-foreground sm:col-span-4">
                  <T>Enter a number of at least 0, or leave the field blank for no cap.</T>
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      {board.danger && <DangerList rules={board.danger} disabled={off} send={send} />}
      <section className="space-y-2">
        <h3 className="text-sm font-medium">
          {gt`Merged changes · ${{ count: board.merged.length }}`}
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>
            Reverting a goal opens pull requests that take back its change and every merged change
            built on it, newest first.
          </T>
        </p>
        {board.merged.map((item) => (
          <div key={item.goalId} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">
              {item.unreviewed !== 1
                ? (item.purpose ?? item.goalId)
                : item.head
                  ? gt`${{ purpose: item.purpose ?? item.goalId }} · merged by hand, not reviewed at ${{ commit: item.head.slice(0, 12) }}`
                  : gt`${{ purpose: item.purpose ?? item.goalId }} · merged by hand, not reviewed`}
            </span>
            <ConfirmedAction
              label={gt`Revert…`}
              title={gt`Revert this goal?`}
              description={
                <T>
                  This opens pull requests that take back “<Var>{item.purpose ?? item.goalId}</Var>”
                  and every merged change built on it, newest first. Undoing it means merging those
                  changes again. The revert counts twice in the goal's cost.
                </T>
              }
              confirm={gt`Open revert pull requests`}
              disabled={off}
              onConfirm={() => {
                void send({ type: "goal.revert", goalId: item.goalId });
              }}
            />
          </div>
        ))}
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">
          {gt`Worktrees kept · ${{ count: board.kept.length }}`}
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>Kept after settling because they hold files git does not track unchanged.</T>
        </p>
        {board.kept.map((item) => (
          <div key={item.threadId} className="space-y-1 rounded border p-2 text-sm">
            <p className="text-xs break-all">{item.summary}</p>
            <ConfirmedAction
              label={gt`Remove…`}
              title={gt`Remove this worktree?`}
              description={
                <T>
                  <Var>{item.summary}</Var> Removing it deletes those files with it; they cannot be
                  brought back.
                </T>
              }
              confirm={gt`Remove with its files`}
              disabled={off}
              onConfirm={() => {
                void send({
                  type: "worktree.remove",
                  threadId: item.threadId,
                  shown: item.summary,
                });
              }}
            />
          </div>
        ))}
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">
          {gt`Cloud runs to check · ${{ count: board.unresolved.length }}`}
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>
            Nothing collects these and nothing has shown that they ended. Check each in its cloud,
            then say so here.
          </T>
        </p>
        {board.unresolved.map((run) => (
          <div key={run.id} className="space-y-1 rounded border p-2 text-sm">
            <p>
              {run.label} · {run.kind === "codex-cloud" ? gt`Codex cloud` : gt`Claude Code cloud`} ·{" "}
              {run.state}
            </p>
            <p className="text-xs text-muted-foreground">
              {run.branchHead
                ? gt`${{ why: run.why }}. Branch ${{ branch: run.branch }}, last commit ${{ commit: run.branchHead.slice(0, 7) }}.`
                : gt`${{ why: run.why }}. Branch ${{ branch: run.branch }}.`}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={off}
              onClick={() => {
                void send({ type: "cloud.ended", assignmentId: run.assignmentId, id: run.id });
              }}
            >
              <T>It has ended</T>
            </Button>
          </div>
        ))}
      </section>
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
    </div>
  );
}
