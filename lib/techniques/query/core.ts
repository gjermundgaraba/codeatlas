import { declOf, entryId, entryNamed, type Decl, type Def, type Entry, type FileEdge, type FileRecord, type Graph, type Layer, type Service, type Units, type EdgeKind } from "../../facts/schema.ts";
import { findScopes, nearNameHint, type Names } from "../../facts/calls.ts";
import { cycles, layerOrder, lift, pageRank } from "../../core/digraph.ts";
import { EDGES, EDGE_RANK, finestEdges, follows, importGraph, typeOnly } from "../../facts/edges.ts";

type IndexFile = Pick<FileRecord, "module" | "test" | "loc"> & { defs: readonly Pick<Def, "name" | "start">[] };
export interface IndexFacts {
  graph: { decls: Readonly<Record<string, Omit<Decl, "exported">>>; refs: Graph["refs"] };
  units: Units | null;
  entries: readonly Entry[];
  names: Names;
  files: Readonly<Record<string, IndexFile>>;
  fileEdges: readonly FileEdge[];
  owner: Readonly<Record<string, string>>;
  moduleOrder: readonly string[];
}
export interface Node {
  id: string; label: string; file?: string; line?: number; end?: number; kind?: string; test?: boolean; module?: string;
  layer?: Layer; service?: Service;
}
export interface Edge { from: string; to: string; kind: EdgeKind; file: string; line: number; count?: number | undefined; names?: readonly string[] }
export type Index = ReturnType<typeof buildIndex>;
export type QueryOpts = { types?: unknown; tests?: unknown; depth?: unknown; limit?: unknown };
export type Params = Record<string, string | undefined>;
export interface Part { node?: string; plain?: boolean; at?: boolean | number; hide?: boolean; thing?: string; label?: string; text?: string; code?: string; ev?: { file: string; line?: number | undefined } | null; paren?: boolean }
export interface Row { parts: (string | Part)[]; depth?: number; detail?: Row[] }
export type Answer = { q: string; title: string; summary: string; rows: Row[]; json: unknown; empty: boolean; error?: undefined; choices?: undefined } | { q: string; error: string; choices: string[] };
type Resolved = { ids: string[]; label?: string; group?: Level | "file"; key?: string; file?: string; module?: string; filesIn?: Set<string>; ambiguous?: undefined } | { ambiguous: string[]; ids?: undefined };

export type QuestionArg = "thing" | "to" | "focus";
export const QUESTIONS: { q: string; ask: string; args: QuestionArg[]; opts: string[]; help: string; needs?: string }[] = [
  { q: "uses", ask: "Who uses {thing}?", args: ["thing"], opts: ["types", "tests"], help: "Direct users: references, imports, needs and wiring." },
  { q: "blast", ask: "What can break if {thing} changes?", args: ["thing"], opts: ["types", "tests", "depth"], help: "Everything that can reach it, grouped by module." },
  { q: "who-provides", ask: "Who provides {thing}?", args: ["thing"], opts: ["tests"], help: "The layers that provide a service and the composition chain up to an entry point.", needs: "service" },
  { q: "path", ask: "How does {thing} reach {to}?", args: ["thing", "to"], opts: ["types", "tests"], help: "The shortest chain of references, imports, needs and wiring." },
  { q: "why", ask: "Why does {thing} depend on {to}?", args: ["thing", "to"], opts: ["tests"], help: "Every direct edge from one to the other, or the shortest path when there is none." },
  { q: "entries", ask: "Where does the program start?", args: [], opts: [], help: "Main functions, routes, handlers a library serves for a contract, workers and background processes." },
  { q: "cycles", ask: "Which modules and files import each other in a cycle?", args: [], opts: ["types"], help: "Strongly connected components of the runtime import graph." },
  { q: "map", ask: "Which files matter for {focus}?", args: ["focus"], opts: ["limit"], help: "The repo map re-ranked toward files that match the words." },
];
export const QUESTION = Object.fromEntries(QUESTIONS.map((x) => [x.q, x]));

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export function buildIndex({ graph, units, entries, names, files, fileEdges, owner, moduleOrder }: IndexFacts) {
  const nodes = new Map<string, Node>();
  const out = new Map<string, Edge[]>(), inn = new Map<string, Edge[]>();
  const node = (id: string, n: Omit<Node, "id"> | Record<string, never>): Node => { if (!nodes.has(id)) nodes.set(id, { id, ...n } as Node); return nodes.get(id)!; };
  for (const [id, d] of Object.entries(graph.decls)) node(id, { label: `${d.name}`, file: d.file, line: d.start, end: d.end, kind: d.kind, test: !!files[d.file]?.test });
  const covered = new Set(Object.values(graph.decls).map((d) => d.file));
  for (const [f, r] of Object.entries(files)) if (!covered.has(f)) node(f, { label: base(f), file: f, line: 1, end: r.loc, kind: "File", test: !!r.test });
  if (units) {
    for (const L of units.layers) node(L.id, { label: L.name, file: L.file, line: L.start, end: L.end, kind: "Layer", test: !!files[L.file]?.test }).layer = L;
    for (const x of units.externals) node(`external:${x.name}`, { label: x.name, kind: "External", module: x.module });
    for (const s of units.services) node(s.id, {}).service = s;
  }
  for (const e of entries) node(entryId(e), { label: `${e.kind} ${e.label}`, file: e.file, line: e.line, kind: "Entry" });
  for (const d of finestEdges({ graph, units, entries, fileEdges })) {
    if (d.from.id === d.to.id) continue;
    const e: Edge = { from: d.from.id, to: d.to.id, kind: d.kind, file: d.file, line: d.line, count: d.count, ...(d.names && { names: d.names }) };
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    (inn.get(e.to) ?? inn.set(e.to, []).get(e.to)!).push(e);
  }
  const modIndex = new Map(moduleOrder.map((m, i) => [m, i]));
  const unitOwners = new Map<string, string>();
  for (const s of units?.services ?? []) {
    unitOwners.set(s.id, s.id);
    for (const p of s.providedBy) if (!unitOwners.has(p)) unitOwners.set(p, s.id);
  }
  for (const n of nodes.values()) {
    if (n.kind === "External") unitOwners.set(n.id, n.id);
    const parent = n.id.replace(/\.[^.#/]+$/, "");
    if (parent !== n.id && unitOwners.has(parent) && !unitOwners.has(n.id)) unitOwners.set(n.id, unitOwners.get(parent)!);
  }
  return { graph, units, entries, names, files, fileEdges, owner, moduleOrder, modIndex, nodes, out, inn, covered, unitOwners };
}

export function resolveThing(ix: Index, raw: unknown): Resolved {
  const q = String(raw ?? "").trim();
  if (!q) return { ids: [] };
  const inFiles = (set: Set<string>) => [...ix.nodes.values()].filter((n) => n.kind !== "Entry" && n.file && set.has(n.file)).map((n) => n.id);
  const g = q.match(GROUP_RE);
  if (g) {
    const kind = g[1] as Level | "file", v = g[2];
    if (kind === "unit") {
      const ids = unitMembers(ix, v);
      return ids.length ? { ids, label: ix.nodes.get(v)?.label ?? v, group: "unit", key: v } : { ids: [] };
    }
    const fs = Object.keys(ix.files).filter((f) => (kind === "file" ? f === v : kind === "module" ? ix.files[f].module === v : ix.owner[f] === v || !!ix.owner[f]?.startsWith(v + ".")));
    if (!fs.length) return { ids: [] };
    const set = new Set(fs);
    return { ids: inFiles(set), label: v, group: kind, key: v, filesIn: set, ...(kind === "file" ? { file: v } : {}), ...(kind === "module" ? { module: v } : {}) };
  }
  if (ix.nodes.has(q)) return { ids: [q], label: ix.nodes.get(q)!.kind === "File" ? q : ix.nodes.get(q)!.label };
  if (ix.nodes.has(`external:${q}`)) return { ids: [`external:${q}`], label: q };
  const ext = [...ix.nodes.values()].filter((n) => n.kind === "External" && (n.label === q || n.label.split(".").pop() === q || n.label.startsWith(q + ".")));
  if (ext.length) return { ids: ext.map((n) => n.id), label: ext[0].label };
  const byName = [...ix.nodes.values()].filter((n) => n.label === q && n.kind !== "Entry");
  if (byName.length) {
    const prod = byName.filter((n) => !n.test);
    const pick = prod.length ? prod : byName;
    const svc = pick.filter((n) => n.service);
    if (svc.length === 1 || pick.length === 1) return { ids: [(svc[0] ?? pick[0])!.id], label: q };
    return { ambiguous: pick.map((n) => n.id) };
  }
  const files = Object.keys(ix.files).filter((f) => f === q || f.endsWith("/" + q));
  if (files.length === 1) return { ids: inFiles(new Set(files)), label: files[0], file: files[0], filesIn: new Set(files) };
  if (files.length > 1) return { ambiguous: files.map((f) => `file:${f}`) };
  const prefix = q.replace(/\/$/, "") + "/";
  const mod = Object.keys(ix.files).filter((f) => ix.files[f].module === q || f.startsWith(prefix));
  if (mod.length) { const set = new Set(mod); return { ids: inFiles(set), label: q, module: q, filesIn: set }; }
  const entries = ix.entries.filter((e) => entryNamed(e, q)).map(entryId);
  if (entries.length > 1) return { ambiguous: entries };
  if (entries.length) return { ids: entries, label: ix.nodes.get(entries[0])!.label };
  const comps = [...new Set(Object.values(ix.owner))];
  if (q.startsWith("system.")) {
    const id = q.slice("system.".length);
    return resolveThing(ix, `component:${comps.filter((c) => id.startsWith(c + ".")).sort((a, b) => b.length - a.length)[0] ?? id}`);
  }
  const named = comps.filter((c) => c === q || c.endsWith("." + q));
  if (named.length > 1) return { ambiguous: named.map((c) => `component:${c}`) };
  if (named.length) return resolveThing(ix, `component:${named[0]}`);
  const decls = [...new Set(findScopes(ix.names, q).map(declOf))].filter((id) => ix.nodes.has(id));
  if (decls.length > 1) return { ambiguous: decls };
  if (decls.length) return { ids: decls, label: `${ix.nodes.get(decls[0])!.label} (which holds ${q})` };
  return { ids: [] };
}
type Unanswered = Extract<Answer, { error: string }>;
function must(ix: Index, question: string, q: unknown, what = "thing"): Extract<Resolved, { ids: string[] }> | Unanswered {
  if (!String(q ?? "").trim()) return { q: question, error: `name a ${what}`, choices: [] };
  const r = resolveThing(ix, q);
  if (r.ambiguous) return { q: question, error: `"${q}" is ambiguous; use one of:\n  ${r.ambiguous.slice(0, 20).join("\n  ")}`, choices: r.ambiguous.slice(0, 20) };
  if (!r.ids.length) return { q: question, error: `nothing in the graph matches "${q}"${nearNameHint(String(q), [...[...ix.nodes.values()].map((n) => n.label), ...ix.entries.map((e) => e.label), ...Object.values(ix.owner)])} (try a declaration, Service.member, a file path, a module or a component, or say which with ${["file", ...levels(ix)].map((k) => `${k}:`).join(", ")})`, choices: [] };
  return r as Extract<Resolved, { ids: string[] }>;
}

function unitMembers(ix: Index, id: string) {
  const n = ix.nodes.get(id);
  if (n?.kind === "External") return [id];
  if (!n?.service) return [];
  return [...ix.unitOwners].filter(([, s]) => s === id).map(([m]) => m);
}

const STRUCTURAL = new Set<EdgeKind>(["ref", "ref-type", "import", "import-type"]);
type LevelSpec = { label: string; available: (ix: Index) => boolean; owner: (ix: Index) => (n: Node) => string | undefined; edge: (e: Edge, ix: Index) => boolean };
export const LEVELS = {
  module: { label: "Modules", available: () => true, owner: (ix) => (n) => (n.file ? ix.files[n.file]?.module : undefined), edge: (e) => STRUCTURAL.has(e.kind) },
  component: { label: "Components", available: () => true, owner: (ix) => (n) => (n.file ? ix.owner[n.file] : undefined), edge: (e) => STRUCTURAL.has(e.kind) },
  unit: { label: "Effect services", available: (ix) => !!ix.units?.services.length, owner: (ix) => (n) => ix.unitOwners.get(n.id), edge: (e, ix) => STRUCTURAL.has(e.kind) || (e.kind === "needs" && ix.nodes.get(e.to)?.kind === "External") },
} satisfies Record<string, LevelSpec>;
export type Level = keyof typeof LEVELS;
export const LEVEL_NAMES = Object.keys(LEVELS) as Level[];
const GROUP_RE = new RegExp(`^(file|${LEVEL_NAMES.join("|")}):(.+)$`);
export function levels(ix: Index) {
  return LEVEL_NAMES.filter((l) => LEVELS[l].available(ix));
}

const show = (ix: Index, id: string) => {
  const n = ix.nodes.get(id);
  if (!n) return id;
  if (n.kind === "External") return `${n.label} (external, ${n.module})`;
  if (n.kind === "Entry") return n.label;
  return `${n.label}  ${n.file}:${n.line}${n.service ? "  [service]" : n.kind === "Layer" ? "  [layer]" : ""}`;
};
const evOf = (e: Edge) => (e.file ? { file: e.file, line: e.line } : null);

export function reach(ix: Index, from: readonly string[], { types = false, tests = false, depth = Infinity, toUsers = true } = {}) {
  const seen = new Map<string, { depth: number; via?: Edge }>(from.map((id) => [id, { depth: 0 }]));
  let frontier = [...from];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: string[] = [];
    for (const id of frontier) for (const e of (toUsers ? ix.inn : ix.out).get(id) ?? []) {
      const n = toUsers ? e.from : e.to;
      if (follows(e.kind, types) && !seen.has(n) && (tests || !ix.nodes.get(n)?.test)) { seen.set(n, { depth: d, via: e }); next.push(n); }
    }
    frontier = next;
  }
  return seen;
}

export function ask(ix: Index, q: string, params: Params = {}, opts: QueryOpts = {}): Answer {
  const walks = (k: EdgeKind) => follows(k, !!opts.types);
  const noTests = (id: string) => !ix.nodes.get(id)?.test || opts.tests;
  const rows: Row[] = [];
  const row = (...parts: (string | Part)[]): Row => { const r: Row = { parts }; rows.push(r); return r; };
  const res = (title: string, summary: string, json: unknown, empty = false) => ({ q, title, summary, rows, json, empty });
  const shortestPath = (from: string[], to: string[], types: boolean): Edge[] | null => {
    const goal = new Set(to);
    const starts = from.filter(noTests).length ? from.filter(noTests) : from;
    const prev = new Map<string, Edge | null>(starts.map((id) => [id, null]));
    let frontier = [...starts], hit: string | null = null;
    while (frontier.length && !hit) {
      const next: string[] = [];
      for (const id of frontier) for (const e of ix.out.get(id) ?? []) {
        if (!follows(e.kind, types) || prev.has(e.to) || !noTests(e.to)) continue;
        prev.set(e.to, e);
        if (goal.has(e.to)) { hit = e.to; break; }
        next.push(e.to);
      }
      frontier = next;
    }
    if (!hit) return null;
    const chain: Edge[] = [];
    for (let e = prev.get(hit); e; e = prev.get(e.from)) chain.unshift(e);
    return chain;
  };
  const pathRows = (chain: Edge[], depth: number) => {
    Object.assign(row({ node: chain[0].from }), { depth: depth - 1 });
    for (const e of chain) Object.assign(row(`${EDGES[e.kind]} → `, { node: e.to }, ...(STRUCTURAL.has(e.kind) || e.kind === "needs" ? [{ ev: evOf(e), at: true }] : [])), { depth });
  };
  const steps = (chain: Edge[]) => chain.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evText(e) }));
  const stepCount = (chain: Edge[]) => `${chain.length} step${chain.length === 1 ? "" : "s"}`;

  if (q === "path") {
    const a = must(ix, q, params.thing, "start"), b = must(ix, q, params.to, "goal");
    if ("error" in a) return a;
    if ("error" in b) return b;
    const chain = shortestPath(a.ids, b.ids, !!opts.types);
    const title = `How does ${a.label} reach ${b.label}?`;
    if (!chain) return res(title, `No path from ${a.label} to ${b.label}${opts.types ? "" : " over value references (try --types)"}.${a.filesIn || b.filesIn ? "" : ` A hop through a queue, a callback or an agent's tool call is not a dependency: trace it with \`atlas flow ${JSON.stringify(params.thing)} --to ${JSON.stringify(params.to)}\`.`}`, { from: params.thing, to: params.to, path: null }, true);
    pathRows(chain, 1);
    return res(title, `${stepCount(chain)} from ${a.label} to ${b.label}:`, { from: params.thing, to: params.to, steps: steps(chain) });
  }

  if (q === "who-provides") {
    const r = must(ix, q, params.thing, "service");
    if ("error" in r) return r;
    const svcIds = r.ids.filter((id) => ix.nodes.get(id)?.service || ix.nodes.get(id)?.kind === "External");
    if (!svcIds.length) return { q, error: `${r.label} is not an Effect service or external; who-provides answers for services`, choices: [] };
    const list = svcIds.map((id) => {
      const providers = (ix.out.get(id) ?? []).filter((e) => e.kind === "provided-by").map((e) => e.to);
      return { service: id, providers: providers.map((p) => ({ id: p, test: !!ix.nodes.get(p)?.test, composedInto: chainUp(ix, p) })), external: ix.nodes.get(id)?.kind === "External" };
    });
    let found = 0;
    for (const s of list) {
      row({ node: s.service });
      if (!s.providers.length) Object.assign(row(s.external ? "provided by the platform at runtime; layers that require it:" : "no layer in the repository provides it"), { depth: 1 });
      if (s.external) for (const e of ix.inn.get(s.service) ?? []) if (e.kind === "needs" && noTests(e.from)) { found++; Object.assign(row({ node: e.from }, { ev: evOf(e), at: true, hide: true }), { depth: 2 }); }
      for (const p of s.providers) {
        if (p.test && !opts.tests) continue;
        found++;
        Object.assign(row("provided by ", { node: p.id }, p.test ? "  (test)" : ""), { depth: 1 });
        for (const c of p.composedInto) Object.assign(row("↑ ", c.entry ? { node: c.id, plain: true } : { node: c.id, ...(c.line != null ? { at: c.line } : {}) }), { depth: 2 });
      }
    }
    const json = list.map((s) => ({ ...s, providers: s.providers.map((p) => ({ ...p, composedInto: p.composedInto.map((c) => c.text) })) }));
    return res(`Who provides ${r.label}?`, "", json, !found);
  }

  if (q === "uses") {
    const r = must(ix, q, params.thing);
    if ("error" in r) return r;
    const set = new Set(r.ids);
    const best = new Map<string, Edge>();
    for (const e of r.ids.flatMap((id) => ix.inn.get(id) ?? [])) {
      if (set.has(e.from) || !walks(e.kind) || !noTests(e.from)) continue;
      const cur = best.get(e.from);
      if (!cur || EDGE_RANK[e.kind] < EDGE_RANK[cur.kind]) best.set(e.from, e);
    }
    const users = [...best.values()].sort((x, y) => (x.file ?? "").localeCompare(y.file ?? ""));
    for (const e of users) row({ node: e.from }, `  ${EDGES[e.kind]}${e.to !== r.ids[0] && r.ids.length > 1 ? ` ${ix.nodes.get(e.to)?.label}` : ""}  `, { ev: evOf(e), paren: true });
    return res(`Who uses ${r.label}?`, `${users.length} direct users of ${r.label}:`, users.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evText(e) })), !users.length);
  }

  if (q === "blast") {
    const r = must(ix, q, params.thing);
    if ("error" in r) return r;
    const seen = new Map([...reach(ix, r.ids, { types: !!opts.types, tests: !!opts.tests, depth: +(opts.depth ?? 99) })].map(([id, x]) => [id, x.depth]));
    for (const id of r.ids) seen.delete(id);
    const byModule: Record<string, { id: string; depth: number }[]> = {};
    for (const [id, d] of seen) {
      const n = ix.nodes.get(id);
      const m = n?.kind === "Entry" ? "entry points" : (n?.file && ix.files[n.file]?.module) || "(other)";
      (byModule[m] ??= []).push({ id, depth: d });
    }
    const filesHit = new Set([...seen.keys()].map((id) => ix.nodes.get(id)?.file).filter(Boolean));
    for (const [m, xs] of Object.entries(byModule).sort((a, b) => b[1].length - a[1].length)) {
      const direct = xs.filter((x) => x.depth === 1);
      const parts: (string | Part)[] = [m === "entry points" || m === "(other)" ? m : { thing: `module:${m}`, label: m }, `: ${xs.length}`];
      if (direct.length) { parts.push("  (direct: "); direct.slice(0, 6).forEach((x, i) => parts.push(...(i ? [", "] : []), { node: x.id, plain: true })); parts.push(direct.length > 6 ? ", …)" : ")"); }
      row(...parts).detail = xs.sort((a, b) => a.depth - b.depth).map((x) => ({ parts: [{ node: x.id }, `  ${x.depth === 1 ? "direct" : `${x.depth} steps away`}`] }));
    }
    return res(`What can break if ${r.label} changes?`, `Changing ${r.label} can affect ${seen.size} declarations in ${filesHit.size} files (references, imports, needs, wiring${opts.types ? ", types" : ""}; tests ${opts.tests ? "included" : "excluded"}):`, { target: r.label, declarations: seen.size, files: filesHit.size, byModule });
  }

  if (q === "why") {
    const a = must(ix, q, params.thing), b = must(ix, q, params.to);
    if ("error" in a) return a;
    if ("error" in b) return b;
    const bs = new Set(b.ids);
    const lvl = a.group && a.group === b.group && LEVELS[a.group === "file" ? "module" : a.group];
    const keep = (e: Edge) => (lvl ? lvl.edge(e, ix) && noTests(e.to) : follows(e.kind, true));
    const es = a.ids.filter(noTests).flatMap((id) => (ix.out.get(id) ?? []).filter((e) => bs.has(e.to) && keep(e)));
    const fileEs = a.filesIn && b.filesIn ? ix.fileEdges.filter((e) => ix.covered.has(e.from) && (opts.tests || !ix.files[e.from]?.test) && a.filesIn!.has(e.from) && b.filesIn!.has(e.to)) : [];
    const count = (k: string) => es.filter((e) => (k === "type") === typeOnly(e.kind)).reduce((s, e) => s + (e.count ?? 1), 0);
    for (const e of es) row({ node: e.from, plain: true }, ` ${EDGES[e.kind]} `, { node: e.to, plain: true }, `${(e.count ?? 1) > 1 ? ` ×${e.count}` : ""}  `, { ev: evOf(e), paren: true });
    for (const e of fileEs.slice(0, 30)) row("import ", { thing: `file:${e.from}`, label: e.from }, " → ", { thing: `file:${e.to}`, label: e.to }, `: ${e.names.join(", ")}${e.typeOnly ? " (types only)" : ""}`);
    const direct = es.length > 0 || fileEs.length > 0;
    const chain = direct ? null : shortestPath(a.ids, b.ids, true);
    if (chain) {
      row(`no direct edge; the shortest path is ${stepCount(chain)}:`);
      pathRows(chain, 2);
    } else if (!direct) row("no direct edge and no path");
    const summary = `${a.label} → ${b.label}: ${es.length} declaration-level edges${lvl ? ` (${count("value")} value and ${count("type")} type-only references)` : ""}${fileEs.length ? `, ${fileEs.length} file imports` : ""}`;
    return res(`Why does ${a.label} depend on ${b.label}?`, summary, { references: es.map((e) => ({ from: e.from, to: e.to, kind: e.kind, count: e.count ?? 1, evidence: evText(e) })), imports: fileEs, path: chain && steps(chain) }, !direct && !chain);
  }

  if (q === "cycles") {
    const { fileC, modC } = importCycles(ix, opts);
    for (const c of modC) row("modules: ", ...c.flatMap((m, i) => [...(i ? [" ⇄ "] : []), { thing: `module:${m}`, label: m }]));
    for (const c of fileC.slice(0, 30)) row("files: ", ...c.flatMap((f, i) => [...(i ? [" ⇄ "] : []), { thing: `file:${f}`, label: f }]));
    return res("Which modules and files import each other in a cycle?", `${modC.length} module cycles, ${fileC.length} file cycles (runtime imports${opts.types ? " and type-only imports" : "; type-only imports ignored"})`, { fileCycles: fileC, moduleCycles: modC });
  }

  if (q === "entries") {
    const es = ix.entries;
    for (const e of es) Object.assign(row({ code: e.kind.padEnd(10) }, " ", { text: e.label.slice(0, 70).padEnd(70) }, " ", { ev: { file: e.file, line: e.line } }, ...(e.unit && ix.nodes.has(e.unit) ? [{ text: " runs ", hide: true }, { node: e.unit, plain: true, hide: true }] : [])), { depth: 1 });
    return res("Where does the program start?", es.length ? "" : "No entry points found; see facts/inventory.json entryCandidates.", es, !es.length);
  }

  if (q === "map") {
    const focus = String(params.focus ?? "");
    const words = focus.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [];
    if (!words.length) return { q, error: "name a word of three or more letters to rank files toward", choices: [] };
    const top = repoMap(ix, words, +(opts.limit ?? 20));
    const title = `Which files matter for "${focus}"?`;
    if (!top) return res(title, `No file or definition matches ${JSON.stringify(words)}.`, [], true);
    for (const [f, r] of top) {
      const defs = ix.files[f].defs.filter((d) => words.some((w) => d.name.toLowerCase().includes(w))).slice(0, 4);
      row({ code: r.toFixed(4) }, "  ", { thing: `file:${f}`, label: f }, ...(defs.length ? ["  (", ...defs.flatMap((d, i) => [...(i ? [", "] : []), { text: `${d.name}:${d.start}`, ev: { file: f, line: d.start }, label: d.name }]), ")"] : []));
    }
    return res(title, `Files most related to ${JSON.stringify(words.join(" "))} (personalized PageRank over imports):`, top.map(([f, r, seed]) => ({ file: f, score: +r.toFixed(4), matched: seed > 0 })));
  }
  return { q, error: `unknown question "${q}"; ask one of ${QUESTIONS.map((x) => x.q).join(", ")}`, choices: [] };
}

const evText = (e: Edge) => (e.file ? (e.line ? `${e.file}:${e.line}` : `import in ${e.file}`) : "");

function chainUp(ix: Index, id: string, seen = new Set<string>()): { id: string; entry: boolean; line: number | undefined; text: string }[] {
  const ups = (ix.inn.get(id) ?? []).filter((e) => (e.kind === "wires" || e.kind === "member" || e.kind === "runs") && !ix.nodes.get(e.from)?.test);
  if (!ups.length || seen.has(id)) return [];
  seen.add(id);
  const e = ups[0], n = ix.nodes.get(e.from);
  const entry = n?.kind === "Entry";
  return [{ id: e.from, entry, line: e.line, text: entry ? n!.label : `${n?.label} (${e.file}:${n?.line})` }, ...chainUp(ix, e.from, seen)];
}

function importCycles(ix: Index, opts: QueryOpts) {
  const fileG = importGraph(ix.files, ix.fileEdges, { types: !!opts.types });
  return { fileC: cycles(fileG), modC: cycles(lift(fileG, (f) => ix.files[f]?.module)) };
}

function repoMap(ix: Index, words: string[], limit: number): [string, number, number][] | null {
  const prod = Object.keys(ix.files).filter((f) => !ix.files[f].test);
  const score = (f: string) => words.reduce((s, w) => s + (f.toLowerCase().includes(w) ? 3 : 0) + ix.files[f].defs.filter((d) => d.name.toLowerCase().includes(w)).length, 0);
  const seed = Object.fromEntries(prod.map((f) => [f, score(f)]));
  const tot = Object.values(seed).reduce((a, b) => a + b, 0);
  if (!tot) return null;
  const idx = Object.fromEntries(prod.map((f, i) => [f, i]));
  const both: [number, number][][] = prod.map(() => []);
  for (const e of ix.fileEdges) if (e.from in idx && e.to in idx) { const w = Math.sqrt(e.weight); both[idx[e.from]].push([idx[e.to], w]); both[idx[e.to]].push([idx[e.from], w]); }
  const rank = pageRank(both, prod.map((f) => seed[f] / tot), { damping: 0.7, iterations: 50 });
  return prod.map((f, i): [string, number, number] => [f, rank[i], seed[f]]).sort((a, b) => b[1] - a[1]).slice(0, limit);
}

export type Matrix = ReturnType<typeof matrix>;
export function matrix(ix: Index, { level = "module", tests = false }: { level?: Level; tests?: boolean } = {}) {
  const L = LEVELS[level];
  const own = L.owner(ix);
  const live = (n: Node | undefined): n is Node => !!n && (tests || !n.test);
  const firstFileByGroup = new Map<string, string | undefined>();
  for (const n of ix.nodes.values()) { if (!live(n) || n.kind === "Entry") continue; const o = own(n); if (o && !firstFileByGroup.has(o)) firstFileByGroup.set(o, n.file); }
  const cells = new Map<string, { from: string; to: string; value: number; type: number; edges: number }>();
  for (const [from, es] of ix.out) {
    const fn = ix.nodes.get(from);
    if (!live(fn)) continue;
    const a = own(fn);
    if (!a) continue;
    for (const e of es) {
      const tn = ix.nodes.get(e.to);
      if (!live(tn) || !L.edge(e, ix)) continue;
      const b = own(tn);
      if (!b || b === a) continue;
      const c = cells.get(`${a}\t${b}`) ?? cells.set(`${a}\t${b}`, { from: a, to: b, value: 0, type: 0, edges: 0 }).get(`${a}\t${b}`)!;
      c[typeOnly(e.kind) ? "type" : "value"] += e.count ?? 1;
      c.edges++;
    }
  }
  const rankOf = (g: string): [number, string] => {
    if (level === "module") return [ix.modIndex.get(g) ?? 1e6, g];
    const file = firstFileByGroup.get(g);
    if (!file) return [-1, g];
    return [(ix.modIndex.get(ix.files[file]?.module ?? "") ?? 1e6) + 0.5, g];
  };
  const valueDeps: Record<string, string[]> = {};
  for (const c of cells.values()) if (c.value) (valueDeps[c.from] ??= []).push(c.to);
  const order = layerOrder([...firstFileByGroup.keys()], valueDeps, rankOf);
  const pos = new Map(order.map((g, i) => [g, i]));
  const cycleOf = new Map<number, number>();
  const groupCycles = cycles(Object.fromEntries(order.map((g) => [g, valueDeps[g] ?? []]))).map((c) => c.map((g) => pos.get(g)!).sort((a, b) => a - b));
  groupCycles.forEach((c, k) => c.forEach((i) => cycleOf.set(i, k)));
  const label = (g: string) => (level === "unit" ? ix.nodes.get(g)?.label ?? g : g);
  const list = [...cells.values()].map((c) => {
    const i = pos.get(c.from)!, j = pos.get(c.to)!;
    const cyc = cycleOf.has(i) && cycleOf.get(i) === cycleOf.get(j);
    return { i, j, value: c.value, type: c.type, edges: c.edges, up: j > i, cycle: cyc };
  });
  return {
    level, label: L.label, tests,
    rows: order.map((g, i) => ({ key: g, label: label(g), thing: `${level}:${g}`, cycle: cycleOf.get(i) ?? null, kind: level === "unit" ? ix.nodes.get(g)?.kind ?? "Service" : level })),
    cells: list, cycles: groupCycles,
    upward: list.filter((c) => c.up && !c.cycle).sort((a, b) => b.value - a.value || b.type - a.type),
  };
}

export function matrixText(m: Matrix) {
  const L = [`Dependency matrix by ${m.level}: ${m.rows.length} rows, lowest layer first (row uses column; tests ${m.tests ? "included" : "excluded"}).`];
  m.rows.forEach((r, i) => L.push(`  ${String(i + 1).padStart(3)} ${r.label}${r.cycle != null ? `  [cycle ${r.cycle + 1}]` : ""}`));
  L.push(`${m.cycles.length} cycles over value references:`);
  m.cycles.forEach((c, k) => L.push(`  cycle ${k + 1}: ${c.map((i) => m.rows[i].label).join(" ⇄ ")}`));
  const up = m.upward;
  L.push(`${up.length} upward dependencies (above the diagonal, outside cycles; they break the layering):`);
  for (const c of up) L.push(`  ${m.rows[c.i].label} → ${m.rows[c.j].label}: ${c.value} value, ${c.type} type-only   (atlas query why ${m.rows[c.i].thing} ${m.rows[c.j].thing})`);
  return L.join("\n");
}

export function answerText(ix: Index, a: Answer) {
  if (a.error !== undefined) return a.error;
  const part = (p: string | Part): string => {
    if (typeof p === "string") return p;
    if (p.hide) return "";
    if (p.code != null) return p.code;
    if (p.node) { const s = p.plain ? ix.nodes.get(p.node)?.label ?? p.node : show(ix, p.node); return p.at ? `${ix.nodes.get(p.node)?.label} (${ix.nodes.get(p.node)?.file}:${typeof p.at === "number" ? p.at : ix.nodes.get(p.node)?.line})` : s; }
    if (p.thing) return p.label ?? "";
    if (p.text) return p.text;
    if (p.ev) { const t = p.ev.line ? `${p.ev.file}:${p.ev.line}` : `import in ${p.ev.file}`; return p.at ? `   (at ${t})` : p.paren ? `(${t})` : t; }
    return "";
  };
  const lines = a.summary ? [a.summary] : [];
  for (const r of a.rows) lines.push("  ".repeat((r.depth ?? 0) + (a.summary ? 1 : 0)) + r.parts.map(part).join("").trimEnd());
  return lines.join("\n");
}

export interface Question { q: string; thing: string; to: string; focus: string; types: boolean; tests: boolean; depth: string; limit: string }
const TEXT_KEYS = ["thing", "to", "focus", "depth", "limit"] as const, FLAG_KEYS = ["types", "tests"] as const;
const QUESTION_KEYS: readonly string[] = ["q", ...TEXT_KEYS, ...FLAG_KEYS];
export function readQuestion(u: URLSearchParams): Question {
  const text = (k: string) => u.get(k) ?? "";
  const flag = (k: string) => u.has(k) && u.get(k) !== "0" && u.get(k) !== "false";
  return { q: text("q"), thing: text("thing"), to: text("to"), focus: text("focus"), types: flag("types"), tests: flag("tests"), depth: text("depth"), limit: text("limit") };
}
export const unknownKeys = (u: URLSearchParams) => [...u.keys()].filter((k) => !QUESTION_KEYS.includes(k));
export function exploreHref(s: Partial<Question> & { q: string }) {
  const u = new URLSearchParams({ q: s.q });
  for (const k of TEXT_KEYS) if (s[k]) u.set(k, s[k]);
  for (const k of FLAG_KEYS) if (s[k]) u.set(k, "1");
  return `explore.html?${u}`;
}
export const askQuestion = (ix: Index, s: Question) =>
  ask(ix, s.q, { thing: s.thing, to: s.to, focus: s.focus }, { types: s.types, tests: s.tests, depth: s.depth || undefined, limit: s.limit || undefined });
export function cliLine(s: Question) {
  const sh = (x: string) => (/^[\w./#:@-]+$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`);
  const args = s.q === "map" ? ["--focus", s.focus] : (QUESTION[s.q]?.args ?? []).map((k) => s[k]);
  const flags = [s.types && "--types", s.tests && "--tests", s.depth && `--depth ${s.depth}`, s.limit && `--limit ${s.limit}`].filter(Boolean);
  return ["atlas query", s.q, ...args.map(sh), ...flags].join(" ");
}

export function catalog(ix: Index) {
  const out: { q: string; label: string; kind: string; sub: string | undefined; test?: boolean; uses?: number; files?: number }[] = [];
  const mods: Record<string, { files: number; test: boolean }> = {};
  for (const r of Object.values(ix.files)) { (mods[r.module] ??= { files: 0, test: true }).files++; if (!r.test) mods[r.module].test = false; }
  for (const [m, x] of Object.entries(mods)) out.push({ q: `module:${m}`, label: m, kind: "module", sub: `${x.files} files`, test: x.test, files: x.files });
  const comps: Record<string, number> = {};
  for (const c of Object.values(ix.owner)) comps[c] = (comps[c] ?? 0) + 1;
  for (const [c, n] of Object.entries(comps)) out.push({ q: `component:${c}`, label: c, kind: "component", sub: `${n} files` });
  for (const [f, r] of Object.entries(ix.files)) out.push({ q: `file:${f}`, label: f, kind: "file", sub: r.module, test: !!r.test });
  for (const n of ix.nodes.values()) {
    if (n.kind === "Entry" || n.kind === "File") continue;
    if (n.label === "(top-level)") continue;
    out.push({ q: n.id, label: n.label, kind: n.service ? "service" : n.kind === "Layer" ? "layer" : n.kind === "External" ? "external" : String(n.kind).toLowerCase(), sub: n.kind === "External" ? n.module : `${n.file}:${n.line}`, test: !!n.test, uses: (ix.inn.get(n.id) ?? []).length });
  }
  return out;
}

export type Packed = ReturnType<typeof packFacts>;
export type ExploreData = Packed & { name: string; head: string; repoUrl: string; levels: Level[] };
export function packFacts({ graph, units, entries, names, files, fileEdges, owner, moduleOrder }: IndexFacts) {
  const fl = Object.keys(files), fi = new Map(fl.map((f, i) => [f, i]));
  const ids = Object.keys(graph.decls), di = new Map(ids.map((d, i) => [d, i]));
  return {
    moduleOrder, units, entries,
    files: fl.map((f): [string, string, number, number, [string, number][]] => { const r = files[f]; return [f, r.module, r.test ? 1 : 0, r.loc, (r.defs ?? []).map((d): [string, number] => [d.name, d.start])]; }),
    decls: ids.map((id): [number, string, string, number, number] => { const d = graph.decls[id]; return [fi.get(d.file)!, d.name, d.kind, d.start, d.end]; }),
    refs: graph.refs.map((r): [number, number, number, number, readonly number[]] => [di.get(r.from)!, di.get(r.to)!, r.kind === "type" ? 1 : 0, r.count ?? 1, r.lines]),
    edges: fileEdges.map((e): [number, number, number, number, readonly string[], number] => [fi.get(e.from)!, fi.get(e.to)!, e.typeOnly ? 1 : 0, e.weight, e.names, e.line]),
    owner: fl.map((f) => owner[f] ?? null),
    scopes: Object.fromEntries(Object.values(names.scopes).map((s) => [s.id, s.parent ?? null])),
    impls: names.impls, ifaceImpls: names.ifaceImpls, sites: names.sites.filter((s) => s.via === "define"),
  };
}
export function unpackFacts(p: Packed): IndexFacts {
  const fl = p.files.map((x) => x[0]);
  const files = Object.fromEntries(p.files.map(([f, module, test, loc, defs]) => [f, { module, test: !!test, loc, defs: defs.map(([name, start]) => ({ name, start })) }]));
  const decls: Record<string, { file: string; name: string; kind: string; start: number; end: number }> = {}, ids: string[] = [];
  for (const [fi, name, kind, start, end] of p.decls) { const id = `${fl[fi]}#${name}`; ids.push(id); decls[id] = { file: fl[fi], name, kind, start, end }; }
  const refs = p.refs.map(([a, b, t, count, lines]) => ({ from: ids[a], to: ids[b], kind: t ? "type" as const : "value" as const, count, lines }));
  const fileEdges = p.edges.map(([a, b, t, weight, names, line]) => ({ from: fl[a], to: fl[b], ...(t ? { typeOnly: true as const } : {}), weight, names, line }));
  const owner = Object.fromEntries(fl.map((f, i) => [f, p.owner[i]]).filter((x): x is [string, string] => !!x[1]));
  const scopes = Object.fromEntries(Object.entries(p.scopes).map(([id, parent]) => { const [file, name] = id.split("#"); return [id, { id, file, name, ...(parent ? { parent } : {}) }]; }));
  return { graph: { decls, refs }, units: p.units, entries: p.entries, names: { scopes, impls: p.impls, ifaceImpls: p.ifaceImpls, sites: p.sites }, files, fileEdges, owner, moduleOrder: p.moduleOrder };
}

export function parseQueryEmbed(arg: string) {
  const [q, qs = ""] = arg.split("?");
  const u = new URLSearchParams(qs);
  const unknown = unknownKeys(u);
  u.set("q", q);
  return { ...readQuestion(u), unknown };
}
