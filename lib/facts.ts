import * as Schema from "effect/Schema";

export interface Def { name: string; kind: string; start: number; end: number; exported: boolean }
export interface Import {
  spec: string;
  file?: string;
  external?: boolean;
  unresolved?: boolean;
  names?: string[];
  typeOnly?: boolean;
  weight?: number;
  line: number;
}
export interface FileRecord {
  lang: string;
  loc: number;
  test: boolean;
  package: string;
  module: string;
  defs: Def[];
  imports: Import[];
  parseError?: string;
  inbound?: number;
  rank?: number;
}
export type Files = Record<string, FileRecord>;
export interface FileEdge { from: string; to: string; weight: number; names: string[]; typeOnly?: true | undefined; line: number }

export interface Decl extends Def { file: string }
export interface Ref { from: string; to: string; kind: "type" | "value"; count: number; lines: number[] }
export interface PackageRef extends Omit<Ref, "to"> { package: string; name: string }
export interface Graph { head?: string; decls: Record<string, Decl>; refs: Ref[]; packageRefs: PackageRef[] }

export interface Service { id: string; name: string; key?: string; file: string; start: number; end: number; style: string; providedBy: string[]; usedBy: string[] }
export interface Layer { id: string; name: string; file: string; start: number; end: number; provides: string[]; requires: string[]; composes: string[]; kinds: string[] }
export interface External { name: string; module: string; requiredBy: string[] }
export interface Entry { kind: string; label: string; file: string; line: number; unit: string; method?: string; path?: string }
export interface CallEntry extends Entry { end: number }
export const declOf = (id: string) => id.replace(/(#[^.#]+)\..*$/, "$1");
export const entryId = (e: Pick<Entry, "kind" | "file" | "line">) => `entry:${e.kind}:${e.file}:${e.line}`;
export const entryNamed = (e: Pick<Entry, "kind" | "label">, q: string) => [e.label, `${e.kind} ${e.label}`].some((x) => x.toLowerCase() === q.toLowerCase());
export interface Use { from: string; to: string; count: number; file: string; line: number }
export interface Units { framework: string; services: Service[]; layers: Layer[]; externals: External[]; uses: Use[] }

export interface Cond { kind: "if" | "else" | "guard" | "case" | "catch" | "handler" | "dynamic" | "callback" | "&&" | "||" | "??"; test?: string; line: number }
export interface Scope { id: string; file: string; name: string; start: number; end: number; parent?: string; fn?: true; inline?: boolean }
export const FUNCTION_PARAMETER_MEMBER = "()";
export interface EarlyExit { test: string; line: number; end: number }
export interface At { scope: string; file: string; line: number; end: number; text: string; cond?: Cond; unless?: EarlyExit[] }
export type Dispatch = { kind: "param"; param: Param } | { kind: "iface"; key: string };
type SiteOf = {
  call: { to: string; ref?: true; input?: Record<string, string> };
  service: { service: string; member: string; input?: Record<string, string> };
  dynamic: { iface: string; member: string; decl: string; dispatch: Dispatch };
  external: { system: string; bind?: string; store?: true; routes?: string[]; lookup?: true };
  register: { system: string; bind: string; member: string; handlers: string[] };
  define: { system: string; handlers: string[]; name?: string };
  next: { to: string; system: string; when?: Guard[] };
  sql: { system: string; writes: string[]; reads: string[]; from?: string; keyword: string; ordered: boolean };
};
export type SiteBody = { [V in keyof SiteOf]: { via: V } & SiteOf[V] }[keyof SiteOf];
export type Site = At & SiteBody;
export type SiteVia<V extends Site["via"]> = Extract<Site, { via: V }>;
export interface Guard { field: string; values: string[]; is: boolean }
export const contradicts = (when: Guard[], input: Record<string, string>) => when.some((g) => g.field in input && g.values.includes(input[g.field]) !== g.is);
export interface Param { fn: string; i: number }
export interface Bind { scope: string; file: string; line: number; args: (Record<string, string | Param> | null)[] }
const bound = (binds: Calls["binds"], p: Param, member: string, seen: Set<string>): string[] =>
  (binds[p.fn] ?? []).flatMap((b) => {
    const v = b.args[p.i]?.[member];
    if (typeof v === "string" || !v) return v ? [v] : [];
    const key = `${v.fn}#${v.i}`;
    return seen.has(key) ? [] : (seen.add(key), bound(binds, v, FUNCTION_PARAMETER_MEMBER, seen));
  });
export const paramTargets = (binds: Calls["binds"], p: Param, member: string) => bound(binds, p, member, new Set());
export const boundTargets = (binds: Calls["binds"], v: string | Param) => typeof v === "string" ? [v] : paramTargets(binds, v, FUNCTION_PARAMETER_MEMBER);
export const callTargets = (impls: Calls["impls"], s: Site): string[] => (s.via === "call" ? [s.to] : s.via === "service" ? impls[s.service]?.[s.member] ?? [] : []);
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
/** Names up to five of `names` close to `q`, for an error that `q` matched nothing: containing it or contained in it, ignoring case, or within two edits. */
export const closeTo = (q: string, names: Iterable<string>) => { const xs = nearNames(q, names); return xs.length ? `; close names: ${xs.join(", ")}` : ""; };
export interface Calls { scopes: Record<string, Scope>; sites: Site[]; impls: Record<string, Record<string, string[]>>; ifaceImpls: Record<string, Record<string, string[]>>; entries: CallEntry[]; binds: Record<string, Bind[]> }

interface ModuleRecord { package: string; files: number; testFiles: number; loc: number; langs: Record<string, number>; inbound: number; outbound: number }
export type Modules = Record<string, ModuleRecord>;
export interface ModuleEdge { from: string; to: string; imports: number; example: string }

export interface Cited { path: string; start: number; end: number; lines: string[]; cut: number; gh: string; claims: string[]; sha: string; hl?: number }

const WtNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: Schema.String,
  ref: Schema.String,
  gh: Schema.String,
  text: Schema.String,
  code: Schema.Array(Schema.NullOr(Schema.Tuple([Schema.Number, Schema.String]))),
  boundary: Schema.optional(Schema.Struct({ kind: Schema.String, note: Schema.String })),
});
export type WtNode = typeof WtNode.Type;
export const WalkthroughSpec = Schema.Struct({
  title: Schema.String,
  sub: Schema.String,
  background: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  intuition: Schema.Array(Schema.String),
  omits: Schema.String,
  default: Schema.String,
  steps: Schema.Array(Schema.Struct({ ...WtNode.fields, out: Schema.String, branches: Schema.Array(WtNode) })),
  quiz: Schema.Array(Schema.Struct({ q: Schema.String, options: Schema.Array(Schema.String), answer: Schema.Number, why: Schema.String, node: Schema.String })),
});
export type WalkthroughSpec = typeof WalkthroughSpec.Type;

const DiagramNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: Schema.optional(Schema.String),
  highlight: Schema.optional(Schema.Boolean),
  k: Schema.optional(Schema.String),
});
const DiagramEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  label: Schema.optional(Schema.String),
  highlight: Schema.optional(Schema.Boolean),
  dashed: Schema.optional(Schema.Boolean),
  k: Schema.optional(Schema.String),
});
export const DiagramSpec = Schema.Struct({
  title: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["flow", "sequence"])),
  nodes: Schema.Array(DiagramNode),
  edges: Schema.Array(DiagramEdge),
});
export type DiagramSpec = typeof DiagramSpec.Type;

export const REFLEXION_CLASSES = ["convergence", "divergence", "absence"] as const;
export const REFLEXION_LEVELS = ["container", "component", "unit"] as const;
export type ReflexionLevelId = (typeof REFLEXION_LEVELS)[number];
export const ReflexionLevel = Schema.Struct({
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, title: Schema.String })),
  arrows: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, cls: Schema.Literals(REFLEXION_CLASSES), total: Schema.Number, weak: Schema.Boolean, row: Schema.String })),
});
export type ReflexionLevel = typeof ReflexionLevel.Type;

export const lineSpan = (start: number, end = start) => `${start}${end !== start ? `-${end}` : ""}`;
export const chipLabel = (file: string, start: number, end = start) => `${file.slice(file.lastIndexOf("/") + 1)}:${lineSpan(start, end)}`;

export function linker(repoUrl: string | undefined, head: string) {
  const base = (repoUrl || "").replace(/\.git$/, "").replace(/\/$/, "");
  return {
    file: (p: string, a?: number | string, b?: number | string) => (base ? `${base}/blob/${head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ""}` : ""}` : "#"),
    commit: (sha: string) => (base ? `${base}/commit/${sha}` : "#"),
  };
}
