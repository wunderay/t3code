// @effect-diagnostics nodeBuiltinImport:off - Reads the clients' source to compare the server methods they call.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  CoordinatorCommand,
  OrchestrationV2Command,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

// The owner's rule (2026-12-11): mobile has desktop's features, since the server does the work.
// A unit is a server method, a client-runtime factory member reaching a method carrying many
// features (SHARED), or "command:<type>" for an orchestration or Coordinator command type named
// in an app or its client-runtime code. Unseen: settings fields an app builds, and HTTP routes.

// Extraction relies on formatted code. The reviewer catches false credit to mobile (a string
// literal such as a keybinding name, dead code) and every HOST_ONLY addition.

// Units web or desktop uses that make sense only on the machine running the server or
// in the desktop shell, each with why. Never a feature a phone or tablet could reasonably offer.
const HOST_ONLY: Readonly<Record<string, string>> = {};

// Units web uses and mobile does not yet, each with what mobile lacks. Only shrinks: a new web
// call is called from mobile or listed in HOST_ONLY, and KNOWN_GAPS_COUNT only lowers.
const KNOWN_GAPS_COUNT = 74;
const KNOWN_GAPS: Readonly<Record<string, string>> = {
  "agentSessions.import": "importing other agents' past sessions at onboarding",
  "agentSessions.scan": "importing other agents' past sessions at onboarding",
  "cloud.getRelayClientStatus": "linking an environment to T3 Connect (relay client)",
  "cloud.installRelayClient": "linking an environment to T3 Connect (relay client)",
  "command:board.limits": "the Coordinator board's limits",
  "command:cloud.ended": "marking a Coordinator cloud run to check as ended",
  "command:danger.reset": "editing the Coordinator danger list",
  "command:danger.set": "editing the Coordinator danger list",
  "command:goal.revert": "opening revert pull requests for a merged Coordinator goal",
  "command:router.weights.set": "the Coordinator router's weights",
  "command:worktree.remove": "removing a worktree the Coordinator kept after settling",
  "createThreadEnvironmentAtoms.prepareDraft":
    "warming a Codex session while a new thread is drafted",
  "device.action": "driving a device: taps, keys and toolbar actions",
  "device.close": "closing a device stream",
  "device.configure": "device settings",
  "device.detail": "device details",
  "device.easAccount": "the Expo EAS account check for device hosts",
  "device.open": "starting or attaching to a device",
  "device.simlockIdentity": "the Simlock host identity check",
  "device.testHost": "testing an SSH or Simlock device host",
  "git.resolvePullRequest": "previewing a pull request before checking it out into a thread",
  "orchestration.getWorktreeThreadIds": "offering to remove a thread's worktree when deleting it",
  "orchestration.searchThreadStream": "streamed find-in-thread results; it waits for all of them",
  "peerLinks.pairLink": "pairing a linked environment",
  "preview.clearProfile": "clearing a server browser profile",
  "preview.open": "opening a link, file or server in a preview",
  "preview.reportProfiles": "browser profile settings for server browsers",
  "preview.reportStatus": "hosting a preview browser",
  "preview.stopLocalServer": "the thread servers panel",
  "projects.listIgnoredFiles": "copying a project to another machine",
  "projects.searchContents": "searching file contents",
  "provider.chatgpt.handoff.subscribe": "ChatGPT profile import and reconnect for Codex",
  "provider.chatgpt.import-profile": "ChatGPT profile import and reconnect for Codex",
  "provider.chatgpt.reconnect-profile": "ChatGPT profile import and reconnect for Codex",
  "provider.install.remove": "removing an installed provider",
  "review.getBranchCommits": "branch commits in the diff view",
  "review.getDiffFileContents": "whole-file contents in the diff view",
  "scheduledTasks.getWebhookDelivery": "the scheduled-task webhook delivery log",
  "scheduledTasks.listWebhookDeliveries": "the scheduled-task webhook delivery log",
  "server.acceptAcpRegistryUrlAuth": "ACP agent sign-in by URL",
  "server.checkOtlpEndpoint": "telemetry export settings",
  "server.checkSecretSource": "checking a secret source",
  "server.deleteAcpRegistrySession": "ACP session and provider management",
  "server.disableAcpRegistryProvider": "ACP session and provider management",
  "server.getHostResources": "load balancing across environments",
  "server.getNpmRelease": "the update notice of a server installed from npm",
  "server.getProcessDiagnostics": "diagnostics settings",
  "server.getProcessResourceHistory": "diagnostics settings",
  "server.getResourceTelemetryHistory": "host resource telemetry",
  "server.getStorageCleanupReport": "storage cleanup",
  "server.getTraceDiagnostics": "diagnostics settings",
  "server.importAcpRegistrySession": "ACP session and provider management",
  "server.listAcpRegistryProviders": "ACP session and provider management",
  "server.listAcpRegistrySessions": "ACP session and provider management",
  "server.logoutAcpRegistry": "ACP session and provider management",
  "server.reclaimDatabaseSpace": "reclaiming database space",
  "server.removeKeybinding": "editing keybindings, which hardware keyboards use",
  "server.removeThreadIsolation": "setting up and removing thread isolation",
  "server.retryResourceTelemetry": "host resource telemetry",
  "server.runStorageCleanup": "storage cleanup",
  "server.setAcpRegistryProvider": "ACP session and provider management",
  "server.setUpThreadIsolation": "setting up and removing thread isolation",
  "server.signalProcess": "diagnostics settings: stopping a process",
  "server.upsertKeybinding": "editing keybindings, which hardware keyboards use",
  "sourceControl.star": "the GitHub star prompt",
  "sourceControl.starred": "the GitHub star prompt",
  subscribeDiscoveredLocalServers: "the thread servers panel",
  subscribeResourceTelemetry: "host resource telemetry",
  "vcs.init": "initializing a git repository",
  "vcs.refreshBranch": "the branch refresh; it refreshes with vcs.refreshStatus",
  "vcs.removeWorktree": "offering to remove a thread's worktree when deleting it",
  "workflows.deleteDefinition": "the workflow definition editor",
  "workflows.getDefinition": "the workflow definition editor",
  "workflows.saveDefinition": "the workflow definition editor",
};

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const RUNTIME_PACKAGE = "@t3tools/client-runtime";
const RUNTIME_DIR = "packages/client-runtime";

const SHARED = new Set<string>([
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  WS_METHODS.serverUpdateSettings,
]);
const METHODS = new Map<string, string>([
  ...Object.entries(WS_METHODS).map(([key, method]) => [`WS_METHODS.${key}`, method] as const),
  ...Object.entries(ORCHESTRATION_V2_WS_METHODS).map(
    ([key, method]) => [`ORCHESTRATION_V2_WS_METHODS.${key}`, method] as const,
  ),
]);
// A comparison, a case label or a type names a method without calling it.
const METHOD_REF =
  /(?<!(?:typeof|case|[!=]==)\s*)\b(?:ORCHESTRATION_V2_)?WS_METHODS\.\w+\b(?!\s*[!=]==)/g;
const COMMAND_TYPES = [OrchestrationV2Command, CoordinatorCommand]
  .flatMap((union) =>
    union.members.flatMap(({ fields: { type } }) =>
      "literals" in type ? [...type.literals] : [type.literal],
    ),
  )
  .join("|")
  .replace(/[.-]/g, "\\$&");
// A quoted command type, but not one in a type union, a comparison or a case label.
const COMMAND_REF = new RegExp(
  String.raw`(?<!(?:case|[!=]==|\|)\s*)(["'])(${COMMAND_TYPES})\1(?!\s*(?:[!=]==|\|))`,
  "g",
);
const commandsIn = (line: string) =>
  [...line.matchAll(COMMAND_REF)].map(([, , type]) => `command:${type}`);
// Any other use of WS_METHODS, such as an alias, hides the method called.
const METHOD_ALIAS = /(?<!typeof\s+)\b(?:ORCHESTRATION_V2_)?WS_METHODS\b(?!\s*\.\s*\w)/;
const aliasesMethods = (source: string) =>
  METHOD_ALIAS.test(source.replace(IMPORT_STATEMENT, "")) || /\bWS_METHODS\s+as\s/.test(source);
// Files whose server methods the scan cannot follow.
const unfollowed = new Set<string>();
// Comments name methods without calling them. A string matches first, so its "//" stays.
const COMMENT =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const TOP = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/;
// A top-level Set, Map or array of methods is a lookup table: it names them without calling them.
const TABLE = /=\s*(?:new\s+(?:Set|Map)\b|\[)/;
const opensTopLevel = (line: string) => /^[^\s})\]>/*]/.test(line);
// A property, a shorthand property or a const: [name, whether it is a const in scope].
const MEMBER = /^\s+(?:(\w+)\??:\s|(\w+),?\s*$|(?:const|let)\s+(\w+)\s*[=:])/;
const memberOf = (line: string) => {
  const match = MEMBER.exec(line);
  return match
    ? ([(match[1] ?? match[2] ?? match[3])!, match[3] !== undefined] as const)
    : undefined;
};
const IMPORT =
  /\bimport\s+(type\s+)?(?:\w+\s*,\s*)?(?:\{([^}]*)\}|\*\s+as\s+(\w+))\s*from\s*["']([^"']+)["']/g;
const RE_EXPORT =
  /\bexport\s+(?:type\s+)?(?:\{([^}]*)\}|\*(?:\s+as\s+(\w+))?)\s*from\s*["']([^"']+)["']/g;
const IMPORT_STATEMENT = /^\s*(?:import|export)\b[^;]*?\bfrom\s*["'][^"']*["'];?/gm;
const IDENT = /(?<!typeof\s+)\b[A-Za-z_$][\w$]*/g;
const ACCESS = /\b([A-Za-z_$][\w$]*)?\s*\??\.\s*([A-Za-z_$][\w$]*)/g;
const KEPT = /\b(\w+)\s*=\s*(\w+)\s*(?:<[^>]*>)?\(/g;
const TEST_PATH =
  /\.(test|spec|stories)\.|(^|\/)(test|tests|__tests__|__mocks__|testkit|testing|test-support|fixtures)\//;

const sourceFiles = (dir: string) =>
  NodeFS.readdirSync(NodePath.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .map((file) => `${dir}/${file.replaceAll("\\", "/")}`)
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts") && !TEST_PATH.test(file));
const read = (file: string) =>
  NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8").replace(
    COMMENT,
    (comment, string?: string) => string ?? comment.replace(/[^\n]/g, ""),
  );

const runtimeFiles = new Set(sourceFiles(`${RUNTIME_DIR}/src`));
const runtimeExports: Record<string, { readonly default: string }> = JSON.parse(
  read(`${RUNTIME_DIR}/package.json`),
).exports;

function resolveModule(from: string, specifier: string): string | undefined {
  if (specifier.startsWith(".")) {
    const base = NodePath.posix.join(NodePath.posix.dirname(from), specifier);
    return [
      base,
      base.replace(/\.js$/, ".ts"),
      `${base}.ts`,
      `${base}.tsx`,
      `${base}/index.ts`,
    ].find((file) => runtimeFiles.has(file));
  }
  if (specifier !== RUNTIME_PACKAGE && !specifier.startsWith(`${RUNTIME_PACKAGE}/`))
    return undefined;
  const entry = runtimeExports[`.${specifier.slice(RUNTIME_PACKAGE.length)}`];
  return entry && NodePath.posix.join(RUNTIME_DIR, entry.default);
}

// A declaration of a client-runtime module; name "*" is the whole module, as a namespace.
interface Binding {
  readonly file: string;
  readonly name: string;
}

// Local name -> the client-runtime binding it imports. A type-only import runs nothing, but says
// which factory's result a function is handed.
function importsOf(file: string, source: string) {
  const imports = new Map<string, Binding & { readonly typeOnly: boolean }>();
  for (const [, typeOnly, names, namespace, specifier] of source.matchAll(IMPORT)) {
    const target = resolveModule(file, specifier!);
    if (!target) continue;
    if (namespace) imports.set(namespace, { file: target, name: "*", typeOnly: !!typeOnly });
    for (const spec of names?.split(",") ?? []) {
      const [name, local = name] = spec
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      const typed = !!typeOnly || /^\s*type\s/.test(spec);
      if (name) imports.set(local!, { file: target, name, typeOnly: typed });
    }
  }
  return imports;
}

// A unit is a top-level declaration of client-runtime, or one member of a top-level factory: a
// property of the object it returns or a const in its body. An app that keeps a factory's result
// calls only the members it reads.
interface Unit {
  readonly methods: Set<string>;
  readonly idents: Set<string>;
  // `a.b` as "a.b" when a is imported, and ".b" for every property read.
  readonly accessed: Set<string>;
  local: boolean;
}
interface RuntimeModule {
  readonly tops: Map<string, Map<string, Unit>>;
  readonly imports: ReturnType<typeof importsOf>;
  readonly reExports: ReadonlyArray<{
    readonly file: string;
    readonly names?: Map<string, string>;
    readonly namespace?: string;
  }>;
}

const modules = new Map<string, RuntimeModule>();
function runtimeModule(file: string): RuntimeModule {
  const cached = modules.get(file);
  if (cached) return cached;
  const source = read(file);
  if (aliasesMethods(source)) unfollowed.add(file);
  const imports = importsOf(file, source);
  const reExports = [...source.matchAll(RE_EXPORT)].flatMap(([, names, namespace, specifier]) => {
    const target = resolveModule(file, specifier!);
    if (!target) return [];
    if (names === undefined) return [{ file: target, ...(namespace ? { namespace } : {}) }];
    const map = new Map<string, string>();
    for (const spec of names.split(",")) {
      const [name, alias = name] = spec
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      if (name) map.set(alias!, name);
    }
    return [{ file: target, names: map }];
  });
  const tops = new Map<string, Map<string, Unit>>();
  let top: string | undefined;
  let table = false;
  // Formatted code nests by indentation. Each open line above: its indent, the outermost member
  // among it and the lines it is nested in, whether it names that member, and under a const, the
  // property one level in, which an app reads when the factory spreads the const ("sent.pin").
  let open: Array<{
    readonly indent: number;
    readonly member?: readonly [string, boolean];
    readonly names: boolean;
    readonly sub?: string;
  }> = [];
  for (const line of source.split("\n")) {
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    let nested: (typeof open)[number] | undefined;
    if (opensTopLevel(line)) {
      top = TOP.exec(line)?.[1];
      table = TABLE.test(line);
      open = [];
    } else if (/^\s*[}\])>]/.test(line)) {
      // A line opening with a closing bracket continues the statement above it.
      nested = open.findLast((entry) => entry.indent < indent);
    } else {
      while (open.length > 0 && open.at(-1)!.indent >= indent) open.pop();
      const parent = open.at(-1);
      const own = memberOf(line);
      const outer = parent?.member ?? own;
      const sub = parent?.sub ?? (parent?.names && parent.member![1] ? own?.[0] : undefined);
      const names = !parent?.member && own !== undefined;
      open.push({ indent, names, ...(outer ? { member: outer } : {}), ...(sub ? { sub } : {}) });
      nested = open.at(-1);
    }
    if (top === undefined) continue;
    const [member, local] = nested?.member ?? ["", false];
    const members = tops.get(top) ?? tops.set(top, new Map()).get(top)!;
    const keys = nested?.sub ? [member, `${member}.${nested.sub}`] : [member];
    for (const key of keys) {
      const unit = members.get(key) ?? {
        methods: new Set(),
        idents: new Set(),
        accessed: new Set(),
        local: false,
      };
      unit.local ||= local && key === member;
      members.set(key, unit);
      if (!table) {
        for (const [ref] of line.matchAll(METHOD_REF)) unit.methods.add(METHODS.get(ref) ?? ref);
        for (const command of commandsIn(line)) unit.methods.add(command);
      }
      for (const [ident] of line.matchAll(IDENT)) unit.idents.add(ident);
      for (const [, object, property] of line.matchAll(ACCESS)) {
        unit.accessed.add(`.${property}`);
        if (object && imports.has(object)) unit.accessed.add(`${object}.${property}`);
      }
    }
  }
  const parsed = { tops, imports, reExports };
  modules.set(file, parsed);
  return parsed;
}

function definition(file: string, name: string, depth = 0): Binding | undefined {
  if (name === "*") return { file, name };
  const module = runtimeModule(file);
  if (module.tops.has(name)) return { file, name };
  if (depth > 8) return undefined;
  for (const reExport of module.reExports) {
    if (reExport.namespace !== undefined) {
      if (reExport.namespace === name) return { file: reExport.file, name: "*" };
      continue;
    }
    const original = reExport.names ? reExport.names.get(name) : name;
    const found = original && definition(reExport.file, original, depth + 1);
    if (found) return found;
  }
  return undefined;
}

// The factories a module imports, whose results it may be handed and read members of.
const factories = new Map<string, Binding[]>();
function factoriesOf(file: string) {
  const cached = factories.get(file);
  if (cached) return cached;
  const found = [...runtimeModule(file).imports.values()].flatMap((imported) => {
    const target = definition(imported.file, imported.name);
    const members = target && runtimeModule(target.file).tops.get(target.name);
    return target && members && members.size > 1 ? [target] : [];
  });
  factories.set(file, found);
  return found;
}

// member "*" is every member of the declaration.
interface UnitRef extends Binding {
  readonly member: string;
}

// The server methods each root reaches through client-runtime, first root first, up to the
// first in `until` when given.
function reach(roots: ReadonlyArray<readonly [UnitRef, string]>, until?: ReadonlySet<string>) {
  const methods = new Map<string, string>();
  const seen = new Set<string>();
  for (const [root, where] of roots) {
    const stack = [root];
    while (stack.length > 0) {
      const ref = stack.pop()!;
      const key = `${ref.file}#${ref.name}#${ref.member}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const module = runtimeModule(ref.file);
      const members = module.tops.get(ref.name);
      if (!members) continue;
      for (const [member, unit] of members) {
        if (ref.member !== "*" && ref.member !== member) continue;
        for (const method of unit.methods) {
          if (!methods.has(method)) methods.set(method, where);
          if (until?.has(method)) return methods;
        }
        for (const ident of unit.idents) {
          const imported = module.imports.get(ident);
          const target =
            ident !== ref.name && module.tops.has(ident)
              ? { file: ref.file, name: ident }
              : imported && !imported.typeOnly
                ? definition(imported.file, imported.name)
                : undefined;
          if (target && target.name !== "*") stack.push({ ...target, member: "*" });
          else if (!target && ident !== member && members.get(ident)?.local) {
            stack.push({ ...ref, member: ident });
          }
        }
        for (const access of unit.accessed) {
          const [object, property] = access.split(".") as [string, string];
          const imported = object ? module.imports.get(object) : undefined;
          if (imported) {
            const space = definition(imported.file, imported.name);
            const target = space?.name === "*" ? definition(space.file, property) : undefined;
            if (target) stack.push({ ...target, member: "*" });
            continue;
          }
          for (const factory of factoriesOf(ref.file)) {
            if (runtimeModule(factory.file).tops.get(factory.name)!.has(property)) {
              stack.push({ ...factory, member: property });
            }
          }
        }
      }
    }
  }
  return methods;
}

// Every unit an app uses: a server method named in its own source or reached through the
// client-runtime declarations it imports, and each factory member it reads that reaches SHARED.
// Value: where the app uses it. Problems: uses the scan cannot follow.
function appUnits(dir: string) {
  const direct = new Map<string, string>();
  const roots: Array<readonly [UnitRef, string]> = [];
  const instances = new Map<string, Binding>();
  const bodies = new Map<string, string>();
  // An app module importing another's factory result under another name: [name, alias].
  const renames: Array<readonly [string, string]> = [];
  const moduleResults = new Set<string>();
  const problems: string[] = [];
  for (const file of sourceFiles(dir)) {
    const source = read(file);
    let table = false;
    for (const line of source.split("\n")) {
      if (opensTopLevel(line)) table = TABLE.test(line);
      if (table) continue;
      const refs = [...line.matchAll(METHOD_REF)].map(([ref]) => METHODS.get(ref) ?? ref);
      for (const method of [...refs, ...commandsIn(line)]) {
        if (!direct.has(method)) direct.set(method, file);
      }
    }
    if (aliasesMethods(source)) unfollowed.add(file);
    const body = source.replace(IMPORT_STATEMENT, "");
    bodies.set(file, body);
    for (const statement of source.match(IMPORT_STATEMENT) ?? []) {
      if (statement.includes(RUNTIME_PACKAGE)) continue;
      for (const [, name, alias] of statement.matchAll(/\b(\w+)\s+as\s+(\w+)/g)) {
        renames.push([name!, alias!]);
      }
    }
    const imports = importsOf(file, source);
    if (imports.size === 0) continue;
    const uses = new Map<string, number>();
    const locals = new RegExp(`(?<!typeof\\s+)\\b(?:${[...imports.keys()].join("|")})\\b`, "g");
    for (const [ident] of body.matchAll(locals)) uses.set(ident, (uses.get(ident) ?? 0) + 1);
    const kept = new Map<string, string[]>();
    for (const match of body.matchAll(KEPT)) {
      const [, name, factory] = match;
      kept.set(factory!, [...(kept.get(factory!) ?? []), name!]);
      const line = body.slice(body.lastIndexOf("\n", match.index) + 1, match.index);
      if (/^(?:export\s+)?const\s+$/.test(line)) moduleResults.add(name!);
    }
    for (const [local, imported] of imports) {
      const target = imported.typeOnly ? undefined : definition(imported.file, imported.name);
      if (!target || !uses.has(local)) continue;
      if (target.name === "*") {
        for (const [, name] of body.matchAll(new RegExp(`\\b${local}\\s*\\.\\s*(\\w+)`, "g"))) {
          const found = definition(target.file, name!);
          if (found) roots.push([{ ...found, member: "*" }, file]);
        }
      } else if (kept.get(local)?.length === uses.get(local)) {
        for (const name of kept.get(local)!) instances.set(name, target);
        roots.push([{ ...target, member: "" }, file]);
      } else roots.push([{ ...target, member: "*" }, file]);
    }
  }
  for (const [name, alias] of renames) {
    const target = instances.get(name);
    if (target) instances.set(alias, target);
    if (moduleResults.has(name)) moduleResults.add(alias);
  }
  if (instances.size > 0) {
    const names = [...instances.keys()].join("|");
    // A result called reaches every member; one handed to client-runtime reaches what it reads.
    const use = new RegExp(`\\b(${names})\\b(?:\\s*\\??\\.\\s*(\\w+)|(\\s*\\())`, "g");
    const destructure = new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(${names})\\b`, "g");
    // An alias of a factory's result kept at module level hides the members read.
    const results = [...instances]
      .filter(([name, target]) => {
        const members = runtimeModule(target.file).tops.get(target.name)!;
        return moduleResults.has(name) && members.size > 1;
      })
      .map(([name]) => name)
      .join("|");
    // A destructure reads its members by name.
    const alias = new RegExp(
      `(?<![=!<>]=?|\\}\\s*)=\\s*(${results})\\b(?!\\s*(?:\\??\\.\\s*\\w|\\())`,
    );
    for (const [file, body] of bodies) {
      const reads = (name: string, member: string) =>
        roots.push([{ ...instances.get(name)!, member }, file]);
      for (const [, name, member] of body.matchAll(use)) reads(name!, member ?? "*");
      for (const [, members, name] of body.matchAll(destructure)) {
        for (const part of members!.split(",")) reads(name!, part.split(":")[0]!.trim());
      }
      const aliased = alias.exec(body)?.[1];
      if (aliased) problems.push(`${file}: aliases ${aliased}; read its members by name.`);
    }
  }
  const units = reach(roots);
  for (const [method, file] of direct) units.set(method, file);
  for (const [root, file] of roots) {
    const members = [...(runtimeModule(root.file).tops.get(root.name)?.keys() ?? [])];
    for (const member of root.member === "*" ? members : [root.member]) {
      const property = member.slice(member.indexOf(".") + 1);
      const key = property ? `${root.name}.${property}` : root.name;
      if (units.has(key)) continue;
      const cacheKey = `${root.file}#${key}`;
      if (!reachesShared.has(cacheKey)) {
        const named = members.filter((name) => name === property || name.endsWith(`.${property}`));
        const refs = named.map((name) => [{ ...root, member: name }, file] as const);
        const methods = [...reach(refs, SHARED).keys()];
        reachesShared.set(
          cacheKey,
          methods.some((method) => SHARED.has(method)),
        );
      }
      if (reachesShared.get(cacheKey)) units.set(key, file);
    }
  }
  return { units, problems };
}
const reachesShared = new Map<string, boolean>();

it("mobile uses every unit web uses, or the unit is listed with a reason", () => {
  const { units: web, problems } = appUnits("apps/web/src");
  const desktop = appUnits("apps/desktop/src");
  problems.push(...desktop.problems);
  for (const [unit, where] of desktop.units) if (!web.has(unit)) web.set(unit, where);
  const { units: mobile, problems: mobileProblems } = appUnits("apps/mobile/src");
  problems.push(...mobileProblems);
  for (const file of unfollowed) {
    problems.push(`${file}: names WS_METHODS other than as WS_METHODS.<key>; name the method.`);
  }
  for (const [unit, where] of [...web].sort(([a], [b]) => a.localeCompare(b))) {
    if (mobile.has(unit) || unit in HOST_ONLY || unit in KNOWN_GAPS) continue;
    problems.push(
      `${unit}: web uses it (${where}), mobile does not. Use it from mobile, or add it to HOST_ONLY with a reason.`,
    );
  }
  const gaps = Object.keys(KNOWN_GAPS).length;
  if (gaps !== KNOWN_GAPS_COUNT) {
    problems.push(
      `KNOWN_GAPS has ${gaps} entries, KNOWN_GAPS_COUNT ${KNOWN_GAPS_COUNT}: lower it as gaps close; never add a gap.`,
    );
  }
  for (const [list, entries] of [
    ["HOST_ONLY", HOST_ONLY],
    ["KNOWN_GAPS", KNOWN_GAPS],
  ] as const) {
    for (const unit of Object.keys(entries)) {
      if (!web.has(unit)) problems.push(`${list} ${unit}: web no longer uses it; remove it.`);
      else if (mobile.has(unit)) problems.push(`${list} ${unit}: mobile uses it now; remove it.`);
      if (list === "HOST_ONLY" && unit in KNOWN_GAPS) {
        problems.push(`${unit}: in both HOST_ONLY and KNOWN_GAPS; keep one.`);
      }
    }
  }
  expect(problems).toEqual([]);
});
