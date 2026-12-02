import * as Schema from "effect/Schema";

const opt = Schema.optionalKey;
const Strings = Schema.Array(Schema.String);
const Num = Schema.Number;
const Str = Schema.String;
const Lookup = Schema.Record(Str, Str);

const Def = Schema.Struct({ name: Str, kind: Str, start: Num, end: Num, exported: Schema.Boolean });
export type Def = typeof Def.Type;
const Import = Schema.Struct({ spec: Str, file: opt(Str), external: opt(Schema.Boolean), unresolved: opt(Schema.Boolean), names: opt(Strings), typeOnly: opt(Schema.Boolean), weight: opt(Num), line: Num });
export type Import = typeof Import.Type;
const FileRecord = Schema.Struct({
  lang: Str, loc: Num, test: Schema.Boolean, package: Str, module: Str, defs: Schema.Array(Def), imports: Schema.Array(Import),
  parseError: opt(Str), inbound: opt(Num), rank: opt(Num),
});
export type FileRecord = typeof FileRecord.Type;
export const Files = Schema.Record(Str, FileRecord);
export type Files = typeof Files.Type;
const FileEdge = Schema.Struct({ from: Str, to: Str, weight: Num, names: Strings, typeOnly: opt(Schema.Literal(true)), line: Num });
export type FileEdge = typeof FileEdge.Type;
export const FileEdges = Schema.Array(FileEdge);

const Decl = Schema.Struct({ ...Def.fields, file: Str });
export type Decl = typeof Decl.Type;
const RefFields = { from: Str, kind: Schema.Literals(["type", "value"]), count: Num, lines: Schema.Array(Num) };
const Ref = Schema.Struct({ ...RefFields, to: Str });
export type Ref = typeof Ref.Type;
const PackageRef = Schema.Struct({ ...RefFields, package: Str, name: Str });
export type PackageRef = typeof PackageRef.Type;
export const Graph = Schema.Struct({ head: Str, decls: Schema.Record(Str, Decl), refs: Schema.Array(Ref), packageRefs: Schema.Array(PackageRef) });
export type Graph = typeof Graph.Type;

const Service = Schema.Struct({ id: Str, name: Str, key: opt(Str), file: Str, start: Num, end: Num, style: Str, providedBy: Strings, usedBy: Strings });
export type Service = typeof Service.Type;
const Layer = Schema.Struct({ id: Str, name: Str, file: Str, start: Num, end: Num, provides: Strings, requires: Strings, composes: Strings, kinds: Strings });
export type Layer = typeof Layer.Type;
const External = Schema.Struct({ name: Str, module: Str, requiredBy: Strings });
export type External = typeof External.Type;
const Entry = Schema.Struct({ kind: Str, label: Str, file: Str, line: Num, unit: Str, method: opt(Str), path: opt(Str) });
export type Entry = typeof Entry.Type;
const CallEntry = Schema.Struct({ ...Entry.fields, end: Num });
export type CallEntry = typeof CallEntry.Type;
export const declOf = (id: string) => id.replace(/(#[^.#]+)\..*$/, "$1");
export const entryId = (e: Pick<Entry, "kind" | "file" | "line">) => `entry:${e.kind}:${e.file}:${e.line}`;
export const entryNamed = (e: Pick<Entry, "kind" | "label">, q: string) => [e.label, `${e.kind} ${e.label}`].some((x) => x.toLowerCase() === q.toLowerCase());
const Use = Schema.Struct({ from: Str, to: Str, count: Num, file: Str, line: Num });
export type Use = typeof Use.Type;
export const Units = Schema.Struct({ framework: Str, services: Schema.Array(Service), layers: Schema.Array(Layer), externals: Schema.Array(External), uses: Schema.Array(Use) });
export type Units = typeof Units.Type;

const Cond = Schema.Struct({ kind: Schema.Literals(["if", "else", "guard", "case", "catch", "handler", "dynamic", "callback", "&&", "||", "??"]), test: opt(Str), line: Num });
export type Cond = typeof Cond.Type;
const Scope = Schema.Struct({ id: Str, file: Str, name: Str, start: Num, end: Num, parent: opt(Str), fn: opt(Schema.Literal(true)), inline: opt(Schema.Boolean) });
export type Scope = typeof Scope.Type;
export const FUNCTION_PARAMETER_MEMBER = "()";
export const CONTRACT_DISPATCH_PREFIX = "contract:";
const EarlyExit = Schema.Struct({ test: Str, line: Num, end: Num });
export type EarlyExit = typeof EarlyExit.Type;
const At = Schema.Struct({ scope: Str, file: Str, line: Num, end: Num, text: Str, cond: opt(Cond), unless: opt(Schema.Array(EarlyExit)), decides: opt(EarlyExit) });
export type At = typeof At.Type;
const Param = Schema.Struct({ fn: Str, i: Num });
export type Param = typeof Param.Type;
const Dispatch = Schema.Union([Schema.Struct({ kind: Schema.Literal("param"), param: Param }), Schema.Struct({ kind: Schema.Literal("iface"), key: Str })]);
export type Dispatch = typeof Dispatch.Type;
const Guard = Schema.Struct({ field: Str, values: Strings, is: Schema.Boolean });
export type Guard = typeof Guard.Type;
const AtFields = At.fields;
const PassedTo = Schema.Struct({ line: Num, text: Str });
const LineSpan = Schema.Struct({ line: Num, end: Num });
export type LineSpan = typeof LineSpan.Type;
const SITES_BUT_SQL = [
  Schema.Struct({ ...AtFields, via: Schema.Literal("call"), to: Str, ref: opt(Schema.Literal(true)), input: opt(Lookup), passedTo: opt(PassedTo) }),
  Schema.Struct({ ...AtFields, via: Schema.Literal("service"), service: Str, member: Str, input: opt(Lookup), passedTo: opt(PassedTo) }),
  Schema.Struct({ ...AtFields, via: Schema.Literal("dynamic"), iface: Str, member: Str, decl: Str, dispatch: Dispatch, passedTo: opt(PassedTo) }),
  Schema.Struct({ ...AtFields, via: Schema.Literal("external"), system: Str, bind: opt(Str), store: opt(Schema.Literal(true)), routes: opt(Strings), api: opt(Schema.Union([Schema.Struct({ host: Str }), Schema.Struct({ file: Str })])), lookup: opt(Schema.Literal(true)) }),
  Schema.Struct({ ...AtFields, via: Schema.Literal("register"), system: Str, bind: Str, member: Str, handlers: Strings }),
  Schema.Struct({ ...AtFields, via: Schema.Literal("define"), system: Str, handlers: Strings, name: opt(Str) }),
  Schema.Struct({ ...AtFields, via: Schema.Literal("next"), to: Str, system: Str, when: opt(Schema.Array(Guard)), with: opt(Strings), constant: opt(LineSpan) }),
] as const;
const Site = Schema.Union([...SITES_BUT_SQL, Schema.Struct({ ...AtFields, via: Schema.Literal("sql"), system: Str, writes: Strings, reads: Strings, from: opt(Str), keyword: Str, ordered: Schema.Boolean })]);
export type Site = typeof Site.Type;
export const tableName = (named: string) => named.replace(/["`]/g, "").split(".").pop()!.toLowerCase();
export type SiteBody = Site extends infer S ? (S extends Site ? Omit<S, keyof At> : never) : never;
export type SiteVia<V extends Site["via"]> = Extract<Site, { via: V }>;
export const contradicts = (when: readonly Guard[], input: Readonly<Record<string, string>>) => when.some((g) => g.field in input && g.values.includes(input[g.field]) !== g.is);
const Bind = Schema.Struct({ scope: Str, file: Str, line: Num, args: Schema.Array(Schema.NullOr(Schema.Record(Str, Schema.Union([Str, Param])))) });
export type Bind = typeof Bind.Type;
const bound = (binds: Calls["binds"], p: Param, member: string, seen: Set<string>): string[] =>
  (binds[p.fn] ?? []).flatMap((b) => {
    const v = b.args[p.i]?.[member];
    if (typeof v === "string" || !v) return v ? [v] : [];
    const key = `${v.fn}#${v.i}`;
    return seen.has(key) ? [] : (seen.add(key), bound(binds, v, FUNCTION_PARAMETER_MEMBER, seen));
  });
export const paramTargets = (binds: Calls["binds"], p: Param, member: string) => bound(binds, p, member, new Set());
export const boundTargets = (binds: Calls["binds"], v: string | Param) => typeof v === "string" ? [v] : paramTargets(binds, v, FUNCTION_PARAMETER_MEMBER);
export const callTargets = (impls: Calls["impls"], s: Site): readonly string[] => (s.via === "call" ? [s.to] : s.via === "service" ? impls[s.service]?.[s.member] ?? [] : []);
export const scopeChain = (scopes: Calls["scopes"], id: string) => { const out: string[] = []; for (let p = scopes[id]; p; p = scopes[p.parent!]) out.push(p.id); return out; };
export type Names = { scopes: Record<string, Pick<Scope, "id" | "file" | "name" | "parent">> } & Pick<Calls, "impls" | "ifaceImpls" | "sites">;
export function findScopes(calls: Names, q: string) {
  if (calls.scopes[q]) return [q];
  const all = Object.values(calls.scopes);
  let xs = all.filter((s) => s.name === q);
  if (!xs.length) xs = all.filter((s) => s.name.split(".").pop() === q);
  if (!xs.length) xs = all.filter((s) => !s.parent && (s.file === q || s.file.endsWith("/" + q)));
  if (xs.length) return xs.map((s) => s.id);
  const defined = calls.sites.filter((s) => s.via === "define").filter((s) => s.name === q).flatMap((s) => s.handlers);
  if (defined.length) return defined;
  const [owner, ...member] = q.split(".");
  return [...Object.entries(calls.impls), ...Object.entries(calls.ifaceImpls)].filter(([id]) => id.split("#")[1] === owner).flatMap(([, members]) => members[member.join(".")] ?? []);
}
const editDistance = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + +(a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
};
const nearNames = (q: string, names: Iterable<string>) => {
  const low = q.toLowerCase();
  return [...new Set(names)].filter((n) => { const x = n.toLowerCase(); return x !== low && (x.includes(low) || (x.length > 3 && low.includes(x)) || editDistance(x, low) <= 2); })
    .sort((a, b) => Math.abs(a.length - q.length) - Math.abs(b.length - q.length) || a.localeCompare(b)).slice(0, 5);
};
export const nearNameHint = (q: string, names: Iterable<string>) => { const xs = nearNames(q, names); return xs.length ? `; close names: ${xs.join(", ")}` : ""; };
const Members = Schema.Record(Str, Schema.Record(Str, Strings));
const CallFields = { scopes: Schema.Record(Str, Scope), ifaceImpls: Members, entries: Schema.Array(CallEntry) };
export const Calls = Schema.Struct({ ...CallFields, sites: Schema.Array(Site), impls: Members, binds: Schema.Record(Str, Schema.Array(Bind)) });
export type Calls = typeof Calls.Type;
export const PythonOutput = Schema.Struct({
  files: Schema.Record(Str, Schema.Struct({ defs: Schema.Array(Def), imports: Schema.Array(Import), parseError: opt(Str) })),
  tests: Strings,
  calls: Schema.Struct({ ...CallFields, sites: Schema.Array(Schema.Union([...SITES_BUT_SQL, Schema.Struct({ ...At.fields, via: Schema.Literal("sql"), system: Str, sql: Str })])) }),
});
export type PythonCalls = typeof PythonOutput.Type["calls"];

const ModuleRecord = Schema.Struct({ package: Str, files: Num, testFiles: Num, loc: Num, langs: Schema.Record(Str, Num), inbound: Num, outbound: Num });
export const Modules = Schema.Record(Str, ModuleRecord);
export type Modules = typeof Modules.Type;
const ModuleEdge = Schema.Struct({ from: Str, to: Str, imports: Num, example: Str });
export type ModuleEdge = typeof ModuleEdge.Type;
export const ModuleEdges = Schema.Array(ModuleEdge);
export const Inventory = Schema.Struct({
  head: Str, files: Num, inScope: Num, analysedFiles: Num,
  langs: Schema.Record(Str, Schema.Struct({ files: Num, testFiles: Num, loc: Num })),
  adapters: Schema.Struct({
    typescript: opt(Schema.Struct({ files: Num, parseErrors: Num, tsconfigs: Num, declarations: Num, references: Num })),
    effect: opt(Schema.Struct({ services: Num, layers: Num, externals: Num, entries: Num })),
    python: opt(Schema.Struct({ files: Num, parseErrors: opt(Num), error: opt(Str) })),
    go: opt(Schema.Struct({ files: Num, modules: Strings })),
  }),
  manifests: Strings, packageScripts: Schema.Record(Str, Schema.Record(Str, Schema.Unknown)),
  ruleFiles: Strings, ci: Strings, deploy: Strings, docs: Strings, entryCandidates: Strings, unimported: Strings,
  moduleCycles: Schema.Array(Strings), fileCycles: Num,
});
export type Inventory = typeof Inventory.Type;

export const Hotspots = Schema.Array(Schema.Struct({ entity: Str, revisions: Num, with_test: Num, churn: Num, loc: Num, module: Str }));
export type Hotspots = typeof Hotspots.Type;
export const Coupling = Schema.Array(Schema.Struct({ entity: Str, coupled: Str, degree: Num, shared: Num, cross_module: Schema.Boolean, imports: Schema.Boolean }));
export type Coupling = typeof Coupling.Type;
export const GitSummary = Schema.Struct({ months: Num, commits: Num, from: Schema.NullOr(Str), to: Schema.NullOr(Str), entities: Num, coupled_pairs: Num, hidden_coupled_pairs: Num });
export type GitSummary = typeof GitSummary.Type;
const Clustering = Schema.Union([
  Schema.Struct({ skipped: Str }),
  Schema.Struct({
    clusters: Num, modularity: Num, ari_vs_modules: Num, nmi_vs_modules: Num,
    split_modules: Schema.Array(Schema.Struct({ module: Str, clusters: Num, sizes: Schema.Array(Num) })),
    detail: Schema.Array(Schema.Struct({ cluster: Num, size: Num, main_module: Str, purity: Num, modules: Schema.Record(Str, Num), outsiders: Strings, members: Strings })),
  }),
]);
export const Clusters = Schema.Struct({ nodes: Num, imports: Clustering, cochange: Clustering, combined: Clustering });
export type Clusters = typeof Clusters.Type;
export const clustered = (c: typeof Clustering.Type) => ("skipped" in c ? null : c);
export const Owners = Lookup;

export const EvidenceRow = Schema.Struct({ file: Str, line: Num, kind: Str, what: Str, from: Str, to: Str });
export type EvidenceRow = typeof EvidenceRow.Type;
const Span = Schema.Tuple([Num, Num]);
const CompEdge = Schema.Struct({ from: Str, to: Str, file: Str, line: Num, detail: Str, count: Num });
const CHANGES = ["added", "edited", "removed"] as const;
const Changed = Schema.Literals(CHANGES);
export type Changed = typeof Changed.Type;
const Shown = Schema.Literals([...CHANGES, "unchanged"]);
export type Shown = typeof Shown.Type;
export const OUTSIDE = "(no component)";
const Placed = { id: Str, parent: Str, change: Shown, name: Str, file: Str, start: Num, end: Num };
const DiagramNode = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("component"), id: Str, change: Shown, hidden: Num }),
  Schema.Struct({ kind: Schema.Literal("declaration"), ...Placed }),
  Schema.Struct({ kind: Schema.Literal("file"), ...Placed, names: Strings }),
  Schema.Struct({ kind: Schema.Literal("partner"), id: Str, parent: Schema.NullOr(Str), with: Schema.Array(Schema.Struct({ node: Str, changed: Str, degree: Num, imports: Schema.Boolean })) }),
]);
export type DiagramNode = typeof DiagramNode.Type;
const EdgeRisk = Schema.Union([Schema.Struct({ kind: Schema.Literals(["undeclared", "cycle"]) }), Schema.Struct({ kind: Schema.Literal("rule"), rule: Str })]);
export type EdgeRisk = typeof EdgeRisk.Type;
const DiagramEdge = Schema.Struct({ from: Str, to: Str, change: Schema.Literals(["added", "removed", "unchanged"]), file: Str, line: Num, count: Num, risks: Schema.Array(EdgeRisk) });
export type DiagramEdge = typeof DiagramEdge.Type;
export const EDGE_KINDS = ["needs", "wires", "runs", "provides", "provided-by", "ref", "import", "package", "member", "ref-type", "import-type", "package-type"] as const;
const EdgeKind = Schema.Literals(EDGE_KINDS);
export type EdgeKind = typeof EdgeKind.Type;
const BlastNode = Schema.Union([
  Schema.Struct({ role: Schema.Literal("changed"), id: Str, name: Str, change: Changed, file: Str, line: Num }),
  Schema.Struct({ role: Schema.Literal("between"), id: Str, names: Strings, file: Str, line: Num }),
  Schema.Struct({ role: Schema.Literal("root"), id: Str, kind: Str, label: Str, file: Str, line: Num }),
]);
export type BlastNode = typeof BlastNode.Type;
export const Change = Schema.Struct({
  id: Str, base: Str, head: Str, title: Str, headline: Str, date: Str, commits: Num,
  files: Schema.Array(Schema.Struct({ path: Str, from: opt(Str), change: Changed, added: Num, removed: Num, binary: Schema.Boolean, hunks: Schema.Array(Schema.Struct({ old: Span, new: Span })) })),
  decls: Schema.Array(Schema.Struct({ id: Str, file: Str, name: Str, kind: Str, change: Changed, start: Num, end: Num, headFile: opt(Str) })),
  components: Schema.Array(Schema.Struct({ id: Str, files: Num, added: Num, removed: Num, change: Changed })),
  diagram: Schema.Struct({ nodes: Schema.Array(DiagramNode), edges: Schema.Array(DiagramEdge) }),
  edgesAdded: Schema.Array(CompEdge), edgesRemoved: Schema.Array(CompEdge),
  blast: Schema.Struct({
    files: Num,
    roots: Schema.Array(Schema.Struct({ kind: Str, label: Str, file: Str, line: Num, steps: Num })),
    tree: Schema.Struct({ nodes: Schema.Array(BlastNode), edges: Schema.Array(Schema.Struct({ from: Str, to: Str, kind: EdgeKind, file: Str, line: Num })) }),
  }),
  risks: Schema.Struct({
    newCycles: Schema.Array(Strings),
    rulesBroken: Schema.NullOr(Schema.Array(Schema.Struct({ rule: Str, statement: Str, what: Str, evidence: Schema.Array(EvidenceRow) }))),
    divergences: Schema.NullOr(Schema.Array(Schema.Struct({ from: Str, to: Str, evidence: Schema.Array(Schema.Struct({ file: Str, line: Num, detail: Str })) }))),
    missingPartners: Schema.Array(Schema.Struct({ changed: Str, partner: Str, degree: Num, shared: Num, imports: Schema.Boolean })),
    staleClaims: Schema.NullOr(Schema.Array(Schema.Struct({ id: Str, page: Str, claim: Str }))),
  }),
  review: Schema.Array(Schema.Struct({ component: Str, files: Strings })),
});
export type Change = typeof Change.Type;


export interface Cited { path: string; start: number; end: number; lines: string[]; cut: number; gh: string; claims: string[]; sha: string; hl?: number }

const WtNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: Schema.String,
  text: Schema.String,
  code: Schema.Array(Schema.Struct({ ref: Schema.String, gh: Schema.String, rows: Schema.Array(Schema.NullOr(Schema.Tuple([Schema.Number, Schema.String]))) })),
  boundary: Schema.optional(Schema.Struct({ kind: Schema.String, note: Schema.String })),
});
export type WtNode = typeof WtNode.Type;
export const WalkthroughSpec = Schema.Struct({
  title: Schema.String,
  sub: Schema.String,
  background: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  intuition: Schema.Array(Schema.String),
  omits: Schema.String,
  steps: Schema.Array(Schema.Struct({ ...WtNode.fields, out: Schema.String, branches: Schema.Array(WtNode) })),
  quiz: Schema.Array(Schema.Struct({ q: Schema.String, options: Schema.Array(Schema.String), answer: Schema.Number, why: Schema.String, node: Schema.String })),
});
export type WalkthroughSpec = typeof WalkthroughSpec.Type;

export const REFLEXION_CLASSES = ["drift", "absence", "undocumented", "divergence", "convergence"] as const;
export const REFLEXION_CLASS_LABELS: Record<(typeof REFLEXION_CLASSES)[number], string> = { drift: "drift", divergence: "unjudged divergences", absence: "unjudged absences", undocumented: "undocumented", convergence: "convergences" };
export const REFLEXION_LEVELS = ["container", "component", "unit"] as const;
export type ReflexionLevelId = (typeof REFLEXION_LEVELS)[number];
export const ReflexionLevel = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, title: Schema.String })),
  arrows: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, cls: Schema.Literals(REFLEXION_CLASSES), total: Schema.Number, weak: Schema.Boolean, row: Schema.String })),
});
export type ReflexionLevel = typeof ReflexionLevel.Type;

export const lineSpan = (start: number, end = start) => `${start}${end !== start ? `-${end}` : ""}`;
export const plainText = (text: string) => text.replace(/`/g, "");
export const nameParts = (text: string) => text.split(/(?<=[ /])|(?<=\w)(?=\.\w)/);
export const chipLabel = (file: string, start: number, end = start) => `${file.slice(file.lastIndexOf("/") + 1)}:${lineSpan(start, end)}`;

export function linker(repoUrl: string | undefined, head: string) {
  const base = (repoUrl || "").replace(/\.git$/, "").replace(/\/$/, "");
  return {
    file: (p: string, a?: number | string, b?: number | string) => (base ? `${base}/blob/${head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ""}` : ""}` : "#"),
    commit: (sha: string) => (base ? `${base}/commit/${sha}` : "#"),
  };
}
