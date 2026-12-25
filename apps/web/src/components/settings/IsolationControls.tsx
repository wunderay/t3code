import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIsolationOverride, ThreadIsolationPolicy } from "@t3tools/contracts/settings";
import { VARIABLES_DESCRIPTION } from "@t3tools/client-runtime/threadIsolation";
import { msg, useGT, useMessages } from "gt-react";
import {
  BanIcon,
  ChevronRightIcon,
  FolderIcon,
  GlobeIcon,
  LockKeyholeIcon,
  MonitorSmartphoneIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useNativeFolderPicker } from "../../hooks/useNativeFolderPicker";
import { Button, InlineButton } from "../ui/button";
import { Switch } from "../ui/switch";
import { IsolationGroups } from "./IsolationGroups";
import { SettingResetButton } from "./settingsLayout";
import {
  BACKEND_CHOICES,
  FALLBACK_DESCRIPTION,
  IsolationChoices,
  ListEditor,
  NETWORK_CHOICES,
  NETWORK_DESCRIPTIONS,
  type useLatestEdit,
  withOverride,
} from "./ThreadIsolationPolicyFields";

const folderKeys = ["readableFolders", "writableFolders", "keptFolders"] as const;
type FolderKey = (typeof folderKeys)[number];
type Edit = ReturnType<typeof useLatestEdit<ThreadIsolationOverride>>["edit"];

export function sharedFolders(policy: ThreadIsolationPolicy, own?: ThreadIsolationOverride) {
  const folders = new Map<string, FolderKey>();
  for (const key of folderKeys) {
    const paths = key === "keptFolders" ? policy.keptFolders : (own?.[key] ?? policy[key]);
    for (const path of paths) folders.set(path, key);
  }
  return folders;
}

// A permission change must remove the old grant in the same write. Untouched lists keep inheriting.
function moveFolder(
  current: ThreadIsolationOverride,
  policy: ThreadIsolationPolicy,
  path: string,
  target: FolderKey | null,
) {
  let next = current;
  for (const key of folderKeys) {
    const entries = current[key] ?? policy[key];
    if (key === target) {
      if (!entries.includes(path)) next = withOverride(next, key, [...entries, path]);
    } else if (entries.includes(path)) {
      next = withOverride(
        next,
        key,
        entries.filter((entry) => entry !== path),
      );
    }
  }
  return next;
}

const SHARED_PROGRAMS = [
  { port: "5037", label: msg("Android emulators"), tool: "adb" },
  { port: "9222", label: msg("Browser DevTools") },
  { port: "11434", label: msg("Ollama"), tool: "OLLAMA_HOST" },
  { port: "1234", label: msg("LM Studio"), tool: "LM_STUDIO_BASE_URL" },
] as const;

/** Programs on this machine every sandboxed thread reaches; set in Settings, shown in a thread. */
function SharedPrograms({
  ports,
  editable,
  disabled,
  onChange,
}: {
  readonly ports: ReadonlyArray<string>;
  readonly editable: boolean;
  readonly disabled: boolean;
  readonly onChange: (
    update: (ports: ReadonlyArray<string>) => ReadonlyArray<string>,
    options?: { readonly onSaved?: () => void; readonly onFailed?: () => void },
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = gt`Shared programs`;
  const known = new Set<string>(SHARED_PROGRAMS.map((program) => program.port));
  const others = ports.filter((port) => !known.has(port));
  const shared = [
    ...SHARED_PROGRAMS.filter((program) => ports.includes(program.port)).map((program) =>
      m(program.label),
    ),
    ...others,
  ];
  return (
    <div className="space-y-2 py-3">
      <div className="flex items-center gap-2 font-semibold">
        <MonitorSmartphoneIcon aria-hidden className="size-4 text-muted-foreground" />
        {label}
      </div>
      {editable ? (
        <>
          {SHARED_PROGRAMS.map((program) => (
            <label key={program.port} className="flex items-center gap-2 text-xs">
              <Switch
                size="sm"
                checked={ports.includes(program.port)}
                aria-label={m(program.label)}
                disabled={disabled}
                onCheckedChange={(on) =>
                  onChange((current) =>
                    on
                      ? [...current.filter((port) => port !== program.port), program.port]
                      : current.filter((port) => port !== program.port),
                  )
                }
              />
              {m(program.label)}
              <span className="font-mono text-muted-foreground">
                {"tool" in program ? `${program.tool} · ${program.port}` : program.port}
              </span>
            </label>
          ))}
          <ListEditor
            listKey="sharedPorts"
            entries={others}
            wide
            showAdd
            disabled={disabled}
            label={gt`Other ports`}
            placeholder={gt`8081 or 8080=LLAMA_URL`}
            onChange={(update, options) =>
              onChange((current) => {
                const kept = current.filter((port) => known.has(port));
                return [...kept, ...(update(current.filter((port) => !known.has(port))) ?? [])];
              }, options)
            }
          />
          <p className="text-xs text-muted-foreground">{gt`Every sandboxed thread reaches these programs on this machine as its own localhost. The programs stay outside the sandbox. PORT=VARIABLE also gives threads a variable with the address to use.`}</p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {shared.length > 0
            ? gt`Shared with every sandboxed thread: ${{ list: shared.join(", ") }}. Change them in Settings.`
            : gt`None shared. Add them in Settings.`}
        </p>
      )}
    </div>
  );
}

export function IsolationControls({
  environmentId,
  policy,
  value,
  edit,
  enabled,
  canOptOut,
  disabled = false,
  backendLocked = false,
  onEnabledChange,
  notice,
  runtimeStatus,
  resetDefault,
}: {
  readonly environmentId: EnvironmentId;
  readonly policy: ThreadIsolationPolicy;
  readonly value: ThreadIsolationOverride;
  readonly edit: Edit;
  readonly enabled: boolean;
  readonly canOptOut: boolean;
  readonly disabled?: boolean;
  readonly backendLocked?: boolean;
  readonly onEnabledChange?: (enabled: boolean) => void;
  readonly notice?: ReactNode;
  readonly runtimeStatus?: ReactNode;
  readonly resetDefault?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const browse = useNativeFolderPicker(environmentId);
  const thread = onEnabledChange === undefined;
  const network = value.network ?? policy.network;
  const backend = value.backend ?? policy.backend;
  const foldersFor = (current: ThreadIsolationOverride) =>
    thread ? sharedFolders(policy, current) : sharedFolders({ ...policy, ...current });
  const folders = foldersFor(value);
  const mode = enabled ? "on" : "off";
  const inheritance = (label: string, ...keys: (keyof ThreadIsolationOverride)[]) => {
    if (!thread) return null;
    return (
      <span className="inline-grid min-h-5 items-center justify-items-start text-xs font-normal [&>*]:col-start-1 [&>*]:row-start-1">
        <span aria-hidden className="invisible">{gt`Inherited`}</span>
        {keys.every((key) => value[key] === undefined) ? (
          <span className="text-xs">
            <InlineButton
              tone="muted"
              title={gt`Set for this thread`}
              aria-label={gt`Set ${{ name: label }} for this thread`}
              onClick={() =>
                edit((current) =>
                  keys.reduce(
                    (next, key) =>
                      key === "disabled" ? next : withOverride(next, key, policy[key]),
                    current,
                  ),
                )
              }
            >{gt`Inherited`}</InlineButton>
          </span>
        ) : (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ name: label }}`}
            tooltip={gt`Use settings defaults`}
            onClick={() =>
              edit((current) =>
                keys.reduce((next, key) => withOverride(next, key, undefined), current),
              )
            }
          />
        )}
      </span>
    );
  };
  const list = (
    key: "hosts" | "environment" | "gitCredentialHosts",
    label: string,
    placeholder: string,
  ) => (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-xs font-medium">
        {label}
        {inheritance(label, key)}
      </div>
      <ListEditor
        listKey={key}
        entries={value[key] ?? policy[key]}
        wide
        showAdd
        disabled={disabled}
        label={label}
        placeholder={placeholder}
        onChange={(update, options) =>
          edit(
            (current) => withOverride(current, key, update(current[key] ?? policy[key]) ?? []),
            options,
          )
        }
      />
    </div>
  );
  const changeFolder = (path: string, target: FolderKey | null) =>
    edit((current) => moveFolder(current, policy, path, target));
  const folderLabel = gt`Shared folders`;
  const runtimeLabel = gt`Sandbox runtime`;
  const networkLabel = gt`Network access`;
  const isolationLabel = gt`Isolation`;
  return (
    <div className="divide-y text-sm group-data-[side=top]/sandbox:flex group-data-[side=top]/sandbox:flex-col-reverse group-data-[side=top]/sandbox:divide-y-reverse">
      <div className="space-y-2 pb-3 group-data-[side=top]/sandbox:pb-0 group-data-[side=top]/sandbox:pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            <ShieldIcon aria-hidden className="size-4 text-primary" />
            {isolationLabel}
            {inheritance(isolationLabel, "disabled", "refuseUnisolated")}
            {!thread && canOptOut ? <span className="size-5">{resetDefault}</span> : null}
          </div>
          <div className="min-w-0">
            <IsolationChoices
              label={isolationLabel}
              disabled={disabled}
              value={mode}
              choices={
                [
                  { value: "off", label: gt`Off`, disabled: !canOptOut },
                  { value: "on", label: gt`On` },
                ] as const
              }
              onChange={(choice) => {
                if (choice === "off" && !canOptOut) return;
                if (onEnabledChange) {
                  onEnabledChange(choice === "on");
                  return;
                }
                // On or off only: a thread's older Prefer/Require choice goes with it.
                edit((current) =>
                  withOverride(
                    withOverride(current, "disabled", choice === "off" ? true : undefined),
                    "refuseUnisolated",
                    undefined,
                  ),
                );
              }}
            />
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {enabled ? m(FALLBACK_DESCRIPTION.refuse) : gt`New sessions run without isolation.`}
        </p>
        {notice}
      </div>
      {enabled ? (
        <>
          <div className="space-y-2 py-3">
            <div className="flex items-center gap-2 font-semibold">
              <GlobeIcon aria-hidden className="size-4 text-muted-foreground" />
              {networkLabel}
              {inheritance(networkLabel, "network")}
            </div>
            <IsolationChoices
              label={networkLabel}
              choices={NETWORK_CHOICES}
              disabled={disabled}
              value={network}
              onChange={(next) => edit((current) => withOverride(current, "network", next))}
            />
            <p className="text-xs text-muted-foreground">{m(NETWORK_DESCRIPTIONS[network])}</p>
            {network === "listed" ? list("hosts", gt`Allowed hosts`, "api.example.com:443") : null}
          </div>
          <IsolationGroups
            environmentId={environmentId}
            chosen={value.groups ?? policy.groups}
            editable={!thread}
            disabled={disabled}
            inheritance={(label) => inheritance(label, "groups")}
            onChange={(update) =>
              edit((current) =>
                withOverride(current, "groups", update(current.groups ?? policy.groups)),
              )
            }
          />
          <SharedPrograms
            ports={thread ? policy.sharedPorts : (value.sharedPorts ?? policy.sharedPorts)}
            editable={!thread}
            disabled={disabled}
            onChange={(update, options) =>
              edit(
                (current) =>
                  withOverride(
                    current,
                    "sharedPorts",
                    update(current.sharedPorts ?? policy.sharedPorts),
                  ),
                options,
              )
            }
          />
          <div className="space-y-2 py-3">
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              <FolderIcon aria-hidden className="size-4 text-muted-foreground" />
              {folderLabel}
              <span className="text-xs tabular-nums text-muted-foreground">{folders.size}</span>
              {inheritance(folderLabel, "readableFolders", "writableFolders")}
            </div>
            <ListEditor
              listKey="readableFolders"
              entries={[]}
              label={folderLabel}
              placeholder="/srv/shared"
              wide
              showAdd
              disabled={disabled}
              onBrowse={browse}
              onChange={(update, options) => {
                const path = update([])?.[0];
                if (!path || folders.has(path)) {
                  options?.onFailed?.();
                  return;
                }
                edit(
                  (current) =>
                    foldersFor(current).has(path)
                      ? current
                      : moveFolder(current, policy, path, "readableFolders"),
                  options,
                );
              }}
            />
            {Array.from(folders)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([path, access]) => {
                const kept = access === "keptFolders";
                const locked = thread && kept;
                return (
                  <div key={path} className="space-y-1.5 rounded-lg border px-2.5 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 basis-28 break-all font-mono text-xs">
                        {path}
                      </span>
                      {locked ? (
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <LockKeyholeIcon aria-hidden className="size-3" />
                          {gt`Always writable`}
                        </span>
                      ) : (
                        <div className="flex items-center gap-1">
                          <IsolationChoices
                            label={path}
                            disabled={disabled}
                            value={access === "readableFolders" ? "read" : "write"}
                            choices={
                              [
                                { value: "read", label: gt`Read` },
                                { value: "write", label: gt`Write` },
                              ] as const
                            }
                            onChange={(next) =>
                              changeFolder(
                                path,
                                next === "read" ? "readableFolders" : "writableFolders",
                              )
                            }
                          />
                          <Button
                            aria-label={gt`Remove ${{ entry: path }}`}
                            variant="ghost-muted"
                            size="icon-xs"
                            disabled={disabled}
                            onClick={() => changeFolder(path, null)}
                          >
                            <XIcon aria-hidden />
                          </Button>
                        </div>
                      )}
                    </div>
                    {!thread && access !== "readableFolders" ? (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Switch
                          size="sm"
                          checked={kept}
                          disabled={disabled}
                          aria-label={gt`Keep access to ${{ path }}`}
                          onCheckedChange={(keep) =>
                            changeFolder(path, keep ? "keptFolders" : "writableFolders")
                          }
                        />
                        {gt`Keep access`}
                      </label>
                    ) : null}
                  </div>
                );
              })}
            {!thread && [...folders.values()].some((key) => key !== "readableFolders") ? (
              <p className="text-xs text-muted-foreground">{gt`Keep access lets every sandboxed thread write to that folder, even after this session ends.`}</p>
            ) : null}
          </div>
          <div className="space-y-2 py-3">
            <div className="flex items-center gap-2 font-semibold">
              <BanIcon aria-hidden className="size-4 text-muted-foreground" />
              {gt`Blocked paths`}
            </div>
            {thread ? (
              <p className="text-xs text-muted-foreground">
                {policy.deniedPaths.length > 0
                  ? gt`Blocked for every sandboxed thread: ${{ list: policy.deniedPaths.join(", ") }}. Change them in Settings.`
                  : gt`None blocked. Add them in Settings.`}
              </p>
            ) : (
              <>
                <ListEditor
                  listKey="deniedPaths"
                  entries={value.deniedPaths ?? policy.deniedPaths}
                  label={gt`Blocked paths`}
                  placeholder=".env"
                  wide
                  showAdd
                  disabled={disabled}
                  onBrowse={browse}
                  onChange={(update, options) =>
                    edit(
                      (current) =>
                        withOverride(
                          current,
                          "deniedPaths",
                          update(current.deniedPaths ?? policy.deniedPaths) ?? [],
                        ),
                      options,
                    )
                  }
                />
                <p className="text-xs text-muted-foreground">{gt`No sandboxed thread can read, change, delete or add to these, even inside its project or shared folders. Enter a file, folder or drive; a path like .env or secrets/ is taken inside each thread's project. A path that does not exist when a thread starts is not blocked for it.`}</p>
              </>
            )}
          </div>
          <details className="group/advanced peer/advanced group-data-[side=top]/sandbox:pb-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md pt-3 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <SlidersHorizontalIcon aria-hidden className="size-4 text-muted-foreground" />
              {gt`Advanced`}
              <span className="ms-auto text-xs font-normal text-muted-foreground">
                {m(BACKEND_CHOICES.find((item) => item.value === backend)?.label ?? backend)}
              </span>
              <ChevronRightIcon
                aria-hidden
                className="size-4 text-muted-foreground group-open/advanced:rotate-90"
              />
            </summary>
            <div className="space-y-3 pt-3">
              <div className="flex items-center gap-2 font-medium">
                {runtimeLabel}
                {inheritance(runtimeLabel, "backend")}
              </div>
              <IsolationChoices
                label={runtimeLabel}
                choices={BACKEND_CHOICES}
                value={backend}
                disabled={disabled || backendLocked}
                onChange={(next) => edit((current) => withOverride(current, "backend", next))}
              />
              {backend === "automatic" ? (
                <p className="text-xs text-muted-foreground">{gt`Auto tries srt first, then Docker.`}</p>
              ) : null}
              {runtimeStatus}
              {list("environment", gt`Environment variables`, "GITHUB_TOKEN")}
              <p className="text-xs text-muted-foreground">{m(VARIABLES_DESCRIPTION)}</p>
              {list("gitCredentialHosts", gt`Git sign-in`, "github.com")}
              <p className="text-xs text-muted-foreground">{gt`Threads can push to these hosts with this machine's Git sign-in, and can read that token.`}</p>
            </div>
          </details>
          {thread && runtimeStatus ? (
            <div className="pt-3 peer-open/advanced:hidden">{runtimeStatus}</div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
