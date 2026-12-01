import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { LikeC4 } from "likec4";
import { listFiles, writeJSON, type Atlas } from "./io.ts";
import type { Facts } from "./load-facts.ts";
import { AtlasError, plural, sample, type AtlasConfig } from "./util.ts";
import { REFLEXION_CLASSES, REFLEXION_LEVELS, declOf, type ReflexionLevelId } from "./facts.ts";
import { EDGES, EDGE_RANK, declName, finestEdges, packageEdges, typeOnly, type Edge, type EdgeKind } from "./edges.ts";

interface Item { kind: EdgeKind; file: string; line: number; target?: string; targetLine?: number; detail: string }
interface Declared { id: string; from: string; to: string; title: string; evidence: string; declaredAs: string }
export interface ReflexionRow {
  level: ReflexionLevelId; from: string; to: string; declared: Declared[]; via: Declared[]; total: number; byKind: Partial<Record<EdgeKind, number>>; files: number; filePairs: number;
  typeOnly: boolean; weak: boolean; items: Item[]; class: ReflexionClass; fromTitle: string; toTitle: string; why?: string;
}
export type Reflexion = ReturnType<typeof reflexion>;

type ReflexionClass = (typeof REFLEXION_CLASSES)[number];
type Ends = { from: string; to: string };
const UNCHECKED = {
  outside: { count: "start outside the code", reason: (u: Ends) => `${u.from} is outside the code, and the code only shows dependencies that start in it` },
  unbound: { count: "end at an element neither mapped nor bound", reason: (u: Ends) => `${u.to} is neither mapped to code nor bound in reflexion.bind or model.externals` },
  runtime: { count: "are #runtime with no code between their ends", reason: () => "no import or service connects its ends, and it is tagged #runtime: it runs outside imports, such as over HTTP or a queue, so it is no absence" },
  inside: { count: "have both ends inside one element", reason: (u: Ends) => `both ends are inside ${u.from}` },
};
type UncheckedWhy = keyof typeof UNCHECKED;
const UNCHECKED_ORDER = Object.keys(UNCHECKED) as UncheckedWhy[];
export const uncheckedReason = (u: Ends & { why: UncheckedWhy[] }) => u.why.map((w) => UNCHECKED[w].reason(u)).join("; ");
export const describeUnchecked = (r: Pick<Reflexion, "unchecked">) => UNCHECKED_ORDER.flatMap((why) => {
  const n = r.unchecked.filter((u) => u.why[0] === why).length;
  return n ? [`${n} ${UNCHECKED[why].count}`] : [];
}).join(", ");
const MAX_ITEMS = 200;

export const loadModel = (atlas: Atlas) => Effect.gen(function* () {
  const mdir = atlas.content("model");
  if (!(yield* listFiles(mdir, ".c4")).length) return null;
  const lc4 = <A>(what: string, f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => new AtlasError({ message: `likec4 ${what}: ${e instanceof Error ? e.message : e}` }) });
  return yield* Effect.acquireUseRelease(
    lc4("load", () => LikeC4.fromWorkspace(mdir, { printErrors: false, logger: false })),
    (lc) => Effect.gen(function* () {
      const where = (fsPath: string, line: number) => `${path.relative(mdir, fsPath)}:${line + 1}`;
      const errors = lc.getErrors().map((e) => `${where(e.sourceFsPath, e.line)}: ${e.message}`);
      if (errors.length) return yield* new ModelInvalid({ errors });
      const model = (yield* lc4("layout", () => lc.layoutedModel())).$data;
      const parsed = (yield* lc4("parse", () => lc.parsedModel())).$data;
      const at: Record<string, string> = {};
      const ls = lc.languageServices;
      const located = [
        ...Object.values(model.elements).map(({ id }) => [`element ${id}`, ls.locate({ element: id })] as const),
        ...Object.values(model.relations).map(({ id }) => [`relation ${id}`, ls.locate({ relation: id })] as const),
        ...Object.values(model.deployments.relations).map(({ id }) => [`deployment ${id}`, ls.locate({ relation: id })] as const),
        ...Object.values(model.deployments.elements).map(({ id }) => [`deployment ${id}`, ls.locate({ deployment: id })] as const),
        ...Object.values(model.views).map(({ id }) => [`view ${id}`, ls.locate({ view: id })] as const),
      ];
      for (const [key, loc] of located) if (loc) at[key] = where(fileURLToPath(loc.uri), loc.range.start.line);
      yield* writeJSON(atlas.build("likec4-model.json"), model);
      return { model: model as any, at, parsedViews: Object.values<any>(parsed.views) };
    }),
    (lc) => Effect.promise(() => lc.dispose()),
  );
});

export class ModelInvalid extends Schema.TaggedError<ModelInvalid>()("ModelInvalid", { errors: Schema.Array(Schema.String) }) {}

type ReflexionFacts = Pick<Facts, "head" | "files" | "owner" | "unitMap" | "graph" | "units" | "fileEdges">;
type CodeFacts = Pick<Facts, "files" | "owner" | "unitMap" | "graph">;

const short = (id: string) => id.replace(/^system\./, "");
const bindsOf = (config: AtlasConfig) => (config.reflexion?.bind ?? []).map((b) => ({ element: b.element, imports: b.imports.map((r) => new RegExp(r)) }));

function codeKeys({ files, owner, unitMap, graph }: CodeFacts) {
  const unitsIn = new Map<string, Set<string | undefined>>();
  for (const [id, d] of Object.entries(graph.decls)) (unitsIn.get(d.file) ?? unitsIn.set(d.file, new Set()).get(d.file)!).add(unitMap[id]);
  const fileUnit = (f: string) => { const us = unitsIn.get(f); return us?.size === 1 ? [...us][0] : undefined; };
  const keyOf = (f: string, decl?: string) => (owner[f] && !files[f]?.test ? `system.${(decl && unitMap[declOf(decl)]) || fileUnit(f) || owner[f]}` : null);
  const unitKeys = new Set(Object.values(unitMap).map((k) => `system.${k}`));
  const componentOf = (k: string) => (unitKeys.has(k) ? k.slice(0, k.lastIndexOf(".")) : k);
  return { keyOf, unitKeys, componentOf };
}

export function reflexionPackages(config: AtlasConfig, facts: CodeFacts) {
  const { keyOf, componentOf } = codeKeys(facts);
  const binds = bindsOf(config);
  const importers = new Map<string, Map<string, boolean>>();
  for (const e of packageEdges(facts.files, facts.graph)) {
    const from = keyOf(e.file, e.from.node);
    if (!from) continue;
    const byComponent = importers.get(e.to.package!) ?? importers.set(e.to.package!, new Map()).get(e.to.package!)!, component = componentOf(from);
    byComponent.set(component, (byComponent.get(component) ?? true) && typeOnly(e.kind));
  }
  return [...importers].map(([name, byComponent]) => ({
    name, boundTo: binds.filter((b) => b.imports.some((re) => re.test(name))).map((b) => b.element),
    components: [...byComponent].map(([id, typesOnly]) => ({ id, typesOnly })).sort((a, b) => a.id.localeCompare(b.id)),
  })).sort((a, b) => a.components.length - b.components.length || a.name.localeCompare(b.name));
}

export const writeReflexion = (atlas: Atlas, model: unknown, facts: Facts) => Effect.gen(function* () {
  const r = reflexion(atlas.config, model, facts);
  yield* writeJSON(atlas.build("reflexion.json"), r);
  return r;
});

export function reflexion(config: AtlasConfig, model: any, { head, files, owner, unitMap, graph, units, fileEdges }: ReflexionFacts) {
  const cfg = config.reflexion ?? {};
  const elements = model?.elements ?? {};
  const title = (id: string): string => elements[id]?.title ?? id;

  const { keyOf, unitKeys, componentOf } = codeKeys({ files, owner, unitMap, graph });
  const components = new Set([...Object.values(owner).map((k) => `system.${k}`), ...unitKeys]);
  const code = new Set([...components].flatMap((k) => [k, k.split(".").slice(0, 2).join(".")]));
  const binds = bindsOf(config);
  const serviceElement = new Map(Object.entries(config.model?.externals ?? {}).flatMap(([name, x]) => (x && x.element ? [[name, x.element]] : [])));
  const bound = new Set([...binds.map((b) => b.element), ...serviceElement.values()]);
  const covers = (anc: string, k: string) => k === anc || k.startsWith(anc + ".");
  const mapped = (e: string) => [...code].some((k) => covers(e, k));
  const checkable = (e: string) => bound.has(e) || mapped(e);
  const liftTo: Record<ReflexionLevelId, (k: string) => string> = {
    unit: (k) => k,
    component: componentOf,
    container: (k) => (code.has(k) ? k.split(".").slice(0, 2).join(".") : k),
  };

  const deps = new Map<string, { from: string; to: string; items: Item[] }>();
  const add = (a: string | null, b: string | null, item: Item) => {
    if (!a || !b || covers(a, b) || covers(b, a)) return;
    const k = `${a}\t${b}`;
    (deps.get(k) ?? deps.set(k, { from: a, to: b, items: [] }).get(k)!).items.push(item);
  };
  const edges = finestEdges({ graph, units, entries: [], fileEdges });
  const providers = new Map<string, Edge[]>();
  for (const e of edges) if (e.kind === "provided-by") (providers.get(e.from.id) ?? providers.set(e.from.id, []).get(e.from.id)!).push(e);
  for (const e of edges) {
    const a = keyOf(e.file, e.from.node);
    if (e.kind === "import" || e.kind === "import-type") add(a, keyOf(e.to.id), { kind: e.kind, file: e.file, line: e.line, target: e.to.id, detail: `${EDGES[e.kind]} ${(e.names ?? []).slice(0, 4).join(", ")}` });
    else if ((e.kind === "ref" || e.kind === "ref-type") && e.from.file !== e.to.file) add(a, keyOf(e.to.file!, e.to.node), { kind: e.kind, file: e.file, line: e.line, target: e.to.file, detail: `${declName(e.from.id)} ${EDGES[e.kind]} ${declName(e.to.id)}${(e.count ?? 1) > 1 ? ` (${e.count}×)` : ""}` });
    else if (e.kind === "needs" && e.to.external) add(a, serviceElement.get(e.to.external) ?? null, { kind: e.kind, file: e.file, line: e.line, detail: `${EDGES.needs} ${e.to.external}` });
    else if (e.kind === "needs") for (const p of providers.get(e.to.id) ?? []) add(a, keyOf(p.to.file!, p.to.node), { kind: e.kind, file: e.file, line: e.line, target: p.to.file, targetLine: p.line, detail: `${EDGES.needs} ${declName(e.to.id)}, ${EDGES["provided-by"]} ${declName(p.to.id)}` });
  }
  const imported = new Set<string>();
  for (const e of packageEdges(files, graph)) {
    const k = `${e.from.id}\t${e.line}\t${e.to.package}`;
    if (imported.has(k)) continue;
    imported.add(k);
    for (const b of binds) if (b.imports.some((re) => re.test(e.to.package!))) add(keyOf(e.file, e.from.node), b.element, { kind: e.kind, file: e.file, line: e.line, detail: `${e.from.node ? `${declName(e.from.node)} ` : ""}${EDGES[e.kind]} ${e.to.package}` });
  }

  const declared: Declared[] = [], unchecked: (Declared & { why: UncheckedWhy[] })[] = [];
  const parentOf = (e: string) => (e.includes(".") ? e.slice(0, e.lastIndexOf(".")) : e);
  for (const [id, r] of Object.entries<any>(model?.relations ?? {})) {
    if (r.tags?.includes("generated")) continue;
    const from = r.tags?.includes("fromParent") ? parentOf(r.target.model) : r.source.model, to = r.tags?.includes("toParent") ? parentOf(r.source.model) : r.target.model;
    const asCode = (e: string) => (checkable(e) ? e : [...components].filter((k) => e.startsWith(k + ".")).sort((x, y) => y.length - x.length)[0] ?? e);
    const parentTags = ["fromParent", "toParent"].filter((t) => r.tags?.includes(t)).map((t) => ` #${t}`).join("");
    const d: Declared = { id, from: asCode(from), to: asCode(to), title: r.title ?? "", evidence: r.metadata?.evidence ?? "", declaredAs: `${r.source.model} -> ${r.target.model}${parentTags}` };
    const why: UncheckedWhy[] = d.from === d.to ? ["inside"] : [...(mapped(d.from) ? [] : ["outside" as const]), ...(checkable(d.to) ? [] : ["unbound" as const])];
    if (r.tags?.includes("runtime") && ![...deps.values()].some((p) => covers(d.from, p.from) && covers(d.to, p.to))) why.push("runtime");
    if (why.length) unchecked.push({ ...d, from, to, why });
    else declared.push(d);
  }

  const weakRule = cfg.weak ?? "allow";
  const summarize = (items: Item[]) => {
    const byKind: Partial<Record<EdgeKind, number>> = {};
    for (const i of items) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
    const types = items.every((i) => typeOnly(i.kind));
    const filePairs = new Set(items.map((i) => `${i.file}\t${i.target ?? ""}`)).size;
    const sorted = [...items].sort((x, y) => EDGE_RANK[x.kind] - EDGE_RANK[y.kind] || x.file.localeCompare(y.file) || x.line - y.line);
    return { total: items.length, byKind, files: new Set(items.map((i) => i.file)).size, filePairs, typeOnly: types, weak: items.length > 0 && types && filePairs <= 1, items: sorted.slice(0, MAX_ITEMS) };
  };
  type Judged = Ends & { why?: string };
  const verdicts: [ReflexionClass, readonly Judged[]][] = [["drift", cfg.drift ?? []], ["undocumented", cfg.undocumented ?? []]];
  const used = new Set<Judged>();
  const rank = (k: string) => (unitKeys.has(k) ? 2 : components.has(k) ? 1 : 0);
  const levels = {} as Record<ReflexionLevelId, ReflexionRow[]>;
  for (const level of REFLEXION_LEVELS) {
    const lift = liftTo[level], at = REFLEXION_LEVELS.indexOf(level);
    const pairs = new Map<string, { from: string; to: string; items: Item[] }>();
    for (const d of deps.values()) {
      const a = lift(d.from), b = lift(d.to);
      if (a === b) continue;
      const k = `${a}\t${b}`;
      (pairs.get(k) ?? pairs.set(k, { from: a, to: b, items: [] }).get(k)!).items.push(...d.items);
    }
    const found = new Map<string, { from: string; to: string; items: Item[]; declared: Declared[] }>();
    if (level !== "unit") for (const p of pairs.values()) found.set(`${p.from}\t${p.to}`, { ...p, declared: [] });
    for (const rel of declared) {
      if (Math.max(rank(rel.from), rank(rel.to)) < at) continue;
      const from = lift(rel.from), to = lift(rel.to);
      if (covers(from, to) || covers(to, from)) continue;
      const k = `${from}\t${to}`;
      if (!found.has(k)) {
        const items = [...pairs.values()].filter((p) => covers(from, p.from) && covers(to, p.to)).flatMap((p) => p.items);
        found.set(k, { from, to, declared: [], items });
      }
      found.get(k)!.declared.push(rel);
    }
    const rows = [...found.values()].map(({ from, to, items, declared: decl }): ReflexionRow => {
      const via = decl.length ? [] : declared.filter((d) => covers(d.from, from) && covers(d.to, to));
      const found: ReflexionClass = decl.length ? (items.length ? "convergence" : "absence") : via.length ? "convergence" : "divergence";
      const below = (d: Judged) => covers(d.from, from) && covers(d.to, to);
      const judging = found === "divergence" ? verdicts.map(([v, list]) => [v, list.filter((d) => below(d) || (lift(d.from) === from && lift(d.to) === to))] as const) : [];
      for (const [, by] of judging) for (const d of by) if (below(d)) used.add(d);
      const [cls, judged] = judging.find(([, by]) => by.length) ?? [found, []];
      const why = judged.flatMap((d) => d.why ?? []).join("; ");
      return { level, from, to, declared: decl, via, ...summarize(items), class: cls, fromTitle: title(from), toTitle: title(to), ...(why && { why }) };
    });
    levels[level] = rows.sort((a, b) => REFLEXION_CLASSES.indexOf(a.class) - REFLEXION_CLASSES.indexOf(b.class) || b.total - a.total || a.from.localeCompare(b.from));
  }

  const strict = cfg.strict === true;
  const warnings: { class: ReflexionClass; level: string; from: string; to: string; text: string }[] = [], problems: string[] = [];
  for (const row of REFLEXION_LEVELS.flatMap((l) => levels[l])) {
    if ((row.class !== "divergence" && row.class !== "absence") || (row.class === "divergence" && row.weak && weakRule === "allow")) continue;
    const ex = row.items[0];
    const msg = row.class === "divergence"
      ? `reflexion divergence (${row.level}): ${row.from} -> ${row.to} is not declared; ${row.total} dependencies${row.typeOnly ? " (types only)" : ""}, e.g. ${ex.file}:${ex.line} ${ex.detail}`
      : `reflexion absence (${row.level}): declared ${row.from} -> ${row.to}${row.declared[0].title ? ` '${row.declared[0].title}'` : ""} has no dependency in the code`;
    if (row.class === "divergence" && !row.weak) problems.push(`${msg}; declare it in content/model with the guidance that states it, or list it in atlas.json reflexion.drift with the rule it breaks or in reflexion.undocumented`);
    else if (row.class === "absence" && strict) problems.push(msg);
    else warnings.push({ class: row.class, level: row.level, from: row.from, to: row.to, text: msg });
  }
  for (const [verdict, list] of verdicts) for (const d of list) {
    if (covers(d.from, d.to) || covers(d.to, d.from)) problems.push(`atlas.json reflexion.${verdict}: ${d.from} -> ${d.to} joins an element to itself or its own parent or child; name the two elements the dependency joins`);
    else if (!used.has(d)) problems.push(`atlas.json reflexion.${verdict}: ${d.from} -> ${d.to} matches no divergence; remove it, or name the elements by their full ids`);
  }
  const counts = Object.fromEntries(REFLEXION_LEVELS.map((l) => [l, { ...Object.fromEntries(REFLEXION_CLASSES.map((c) => [c, levels[l].filter((r) => r.class === c).length])), weakDivergence: levels[l].filter((r) => r.class === "divergence" && r.weak).length }])) as Record<ReflexionLevelId, Record<ReflexionClass | "weakDivergence", number>>;
  unchecked.sort((a, b) => UNCHECKED_ORDER.indexOf(a.why[0]!) - UNCHECKED_ORDER.indexOf(b.why[0]!));
  const allowsOnly = (d: Declared) => covers(d.from, d.to) || covers(d.to, d.from);
  return { head, weakRule, strict, counts, declared: declared.filter((d) => !allowsOnly(d)).length, allowing: declared.filter(allowsOnly).length, unchecked, levels, warnings, problems, bound: [...bound] };
}

export const describeReflexion = (r: Reflexion) => REFLEXION_LEVELS.flatMap((l) => {
  const c = r.counts[l];
  const warned = (cls: ReflexionClass) => {
    const rows = r.warnings.filter((w) => w.level === l && w.class === cls);
    return rows.length ? `${rows.length} warned: ${sample(rows.map((w) => `${short(w.from)} -> ${short(w.to)}`), 4)}` : "";
  };
  const weak = c.weakDivergence && r.weakRule === "allow" ? `${c.weakDivergence} weak, not warned` : "";
  const detail = (parts: string[]) => (parts.some(Boolean) ? ` (${parts.filter(Boolean).join("; ")})` : "");
  const found = [c.drift ? `${c.drift} drift` : "", c.divergence ? plural(c.divergence, "divergence") + detail([warned("divergence"), weak]) : "", c.absence ? plural(c.absence, "absence") + detail([warned("absence")]) : "", c.undocumented ? `${c.undocumented} undocumented` : ""].filter(Boolean);
  return found.length ? [`${l}: ${found.join(", ")}`] : [];
}).join("; ");

export const packagesText = (packages: ReturnType<typeof reflexionPackages>) => [
  `external packages the code imports, by import path, those imported by the fewest components first:`,
  ...packages.map((p) => `  ${p.name}  ${p.components.map((c) => `${short(c.id)}${c.typesOnly ? " (types only)" : ""}`).join(", ")}${p.boundTo.length ? `  [bound to ${p.boundTo.join(", ")}]` : ""}`),
].join("\n");

const LISTED_BY_DEFAULT: ReflexionClass[] = ["drift", "divergence", "absence"];

export function reflexionText(r: Reflexion, { level, cls, evidence = 5 }: { level?: ReflexionLevelId; cls?: ReflexionClass; evidence?: number } = {}) {
  const levels = level ? [level] : REFLEXION_LEVELS.filter((x) => r.levels[x].length);
  const L: string[] = [];
  L.push(`reflexion @ ${r.head.slice(0, 8)}: ${plural(r.declared, "declared relation")} checked against the code, ${r.allowing ? `${r.allowing} #fromParent/#toParent that only allow the pairs below them, ` : ""}${r.unchecked.length} not checkable${r.unchecked.length ? ` (${describeUnchecked(r)})` : ""}; weak edges ${r.weakRule === "allow" ? "count as present, weak divergences do not warn" : "warn"}${cls ? "" : "; --class undocumented and --class convergence list the rest"}`);
  for (const l of levels) {
    const c = r.counts[l];
    L.push(`  ${`${l}:`.padEnd(10)} ${c.drift} drift, ${plural(c.divergence, "divergence")} (${c.weakDivergence} weak), ${plural(c.absence, "absence")}, ${c.undocumented} undocumented, ${plural(c.convergence, "convergence")}`);
  }
  for (const l of levels) {
    const rows = r.levels[l].filter((x) => (cls ? x.class === cls : LISTED_BY_DEFAULT.includes(x.class)));
    if (rows.length) L.push(`\n${l} level:`);
    for (const row of rows) {
      const kinds = Object.entries(row.byKind).map(([k, n]) => `${EDGES[k as EdgeKind]} ×${n}`).join(", ");
      const why = row.declared.length ? `declared '${row.declared[0].title}'` : row.via.length ? `allowed by ${row.via[0].declaredAs}` : row.why ? `drift: ${row.why}` : row.class === "undocumented" ? "no guidance states it" : "not declared";
      L.push(`  ${row.class.padEnd(11)} ${row.from} -> ${row.to}  [${why}]${row.total ? `  ${kinds}${row.weak ? "  WEAK" : ""}` : ""}`);
      for (const i of row.items.slice(0, evidence)) L.push(`      ${i.file}:${i.line}  ${i.detail}`);
      if (row.total > evidence && evidence) L.push(`      … ${row.total - evidence} more`);
    }
  }
  if (r.unchecked.length && !cls) {
    L.push(`\nnot checkable:`);
    for (const u of r.unchecked) L.push(`  ${u.why[0]!.padEnd(8)} ${u.declaredAs} '${u.title}': ${uncheckedReason(u)}`);
  }
  return L.join("\n");
}
