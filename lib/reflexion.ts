import path from "node:path";
import * as Effect from "effect/Effect";
import { likec4, listFiles, makeDirectory, readJSON, writeJSON, type Atlas, type Facts } from "./io.ts";
import { AtlasError, type AtlasConfig } from "./util.ts";
import { REFLEXION_CLASSES } from "./facts.ts";
import { EDGES, EDGE_RANK, declName, depEdges, packageEdges, typeOnly, type Edge, type EdgeKind } from "./edges.ts";

interface Item { kind: EdgeKind; file: string; line: number; target?: string; targetLine?: number; detail: string }
interface Declared { id: string; from: string; to: string; title: string; evidence: string; declaredAs?: string }
export interface ReflexionRow {
  level: string; from: string; to: string; declared: Declared[]; via: Declared[]; total: number; byKind: Partial<Record<EdgeKind, number>>; files: number; filePairs: number;
  typeOnly: boolean; weak: boolean; items: Item[]; class: ReflexionClass; fromTitle: string; toTitle: string;
}
export type Reflexion = ReturnType<typeof reflexion>;

type ReflexionClass = (typeof REFLEXION_CLASSES)[number];
const MAX_ITEMS = 200;

export const exportModel = (atlas: Atlas) => Effect.gen(function* () {
  const mdir = atlas.content("model");
  if (!(yield* listFiles(mdir, ".c4")).length) return null;
  const out = atlas.build("likec4-model.json");
  yield* makeDirectory(path.dirname(out));
  const x = yield* likec4(["export", "json", "-o", out, mdir]);
  if (x.code !== 0) return yield* new AtlasError({ message: `likec4 export json failed: ${(x.stderr || x.stdout).slice(-600)}` });
  return yield* readJSON(out);
});

type ReflexionFacts = Pick<Facts, "head" | "files" | "owner" | "graph" | "units" | "fileEdges">;

export const writeReflexion = (atlas: Atlas, model: unknown, facts: Facts) => Effect.gen(function* () {
  const r = reflexion(atlas.config, model, facts);
  yield* writeJSON(atlas.build("reflexion.json"), r);
  return r;
});

export function reflexion(config: AtlasConfig, model: any, { head, files, owner, graph, units, fileEdges }: ReflexionFacts) {
  const cfg = config.reflexion ?? {};
  const elements = model?.elements ?? {};
  const title = (id: string): string => elements[id]?.title ?? id;

  const keyOf = (f: string) => (owner[f] && !files[f]?.test ? `system.${owner[f]}` : null);
  const components = new Set(Object.values(owner).map((k) => `system.${k}`));
  const code = new Set([...components].flatMap((k) => [k, k.split(".").slice(0, 2).join(".")]));
  const binds = (cfg.bind ?? []).map((b) => ({ element: b.element, imports: b.imports.map((r) => new RegExp(r)) }));
  const serviceElement = new Map(Object.entries(config.model?.externals ?? {}).flatMap(([name, x]) => (x && x.element ? [[name, x.element]] : [])));
  const bound = new Set([...binds.map((b) => b.element), ...serviceElement.values()]);
  const lift = (k: string) => (code.has(k) ? k.split(".").slice(0, 2).join(".") : k);
  const covers = (anc: string, k: string) => k === anc || k.startsWith(anc + ".");
  const mapped = (e: string) => [...code].some((k) => covers(e, k));
  const checkable = (e: string) => bound.has(e) || mapped(e);

  const deps = new Map<string, { from: string; to: string; items: Item[] }>();
  const add = (a: string | null, b: string | null, item: Item) => {
    if (!a || !b || a === b) return;
    const k = `${a}\t${b}`;
    (deps.get(k) ?? deps.set(k, { from: a, to: b, items: [] }).get(k)!).items.push(item);
  };
  const edges = depEdges({ graph, units, entries: [], fileEdges });
  const providers = new Map<string, Edge[]>();
  for (const e of edges) if (e.kind === "provided-by") (providers.get(e.from.id) ?? providers.set(e.from.id, []).get(e.from.id)!).push(e);
  for (const e of edges) {
    const a = keyOf(e.file);
    if (e.kind === "import" || e.kind === "import-type") add(a, keyOf(e.to.id), { kind: e.kind, file: e.file, line: e.line, target: e.to.id, detail: `${EDGES[e.kind]} ${(e.names ?? []).slice(0, 4).join(", ")}` });
    else if ((e.kind === "ref" || e.kind === "ref-type") && e.from.file !== e.to.file) add(a, keyOf(e.to.file!), { kind: e.kind, file: e.file, line: e.line, target: e.to.file, detail: `${declName(e.from.id)} ${EDGES[e.kind]} ${declName(e.to.id)}${(e.count ?? 1) > 1 ? ` (${e.count}×)` : ""}` });
    else if (e.kind === "needs" && e.to.external) add(a, serviceElement.get(e.to.external) ?? null, { kind: e.kind, file: e.file, line: e.line, detail: `${EDGES.needs} ${e.to.external}` });
    else if (e.kind === "needs") for (const p of providers.get(e.to.id) ?? []) add(a, keyOf(p.to.file!), { kind: e.kind, file: e.file, line: e.line, target: p.to.file, targetLine: p.line, detail: `${EDGES.needs} ${declName(e.to.id)}, ${EDGES["provided-by"]} ${declName(p.to.id)}` });
  }
  const imported = new Set<string>();
  for (const e of packageEdges(files)) {
    const k = `${e.file}\t${e.line}\t${e.to.package}`;
    if (imported.has(k)) continue;
    imported.add(k);
    for (const b of binds) if (b.imports.some((re) => re.test(e.to.package!))) add(keyOf(e.file), b.element, { kind: e.kind, file: e.file, line: e.line, detail: `${EDGES[e.kind]} ${e.to.package}` });
  }

  const declared: Declared[] = [], unchecked: (Declared & { reason: string })[] = [];
  for (const [id, r] of Object.entries<any>(model?.relations ?? {})) {
    const from = r.source.model, to = r.target.model;
    if (r.tags?.includes("generated")) continue;
    const asCode = (e: string) => (checkable(e) ? e : [...components].filter((k) => e.startsWith(k + ".")).sort((x, y) => y.length - x.length)[0] ?? e);
    if (bound.has(from) && !mapped(from)) { unchecked.push({ id, from, to, title: r.title ?? "", evidence: r.metadata?.evidence ?? "", reason: `${from} is bound, and the code shows dependencies into a bound element, never out of it` }); continue; }
    const d: Declared = { id, from: asCode(from), to: asCode(to), title: r.title ?? "", evidence: r.metadata?.evidence ?? "" };
    if (d.from !== from || d.to !== to) d.declaredAs = `${from} -> ${to}`;
    if (d.from === d.to) { unchecked.push({ ...d, from, to, reason: `both ends are inside ${d.from}` }); continue; }
    const bad = [d.from, d.to].filter((e) => !checkable(e));
    if (bad.length) unchecked.push({ ...d, from, to, reason: `${bad.join(" and ")} ${bad.length > 1 ? "are" : "is"} neither mapped to code nor bound in reflexion.bind or model.externals` });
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
  const levels: Record<string, ReflexionRow[]> = { component: [], container: [] };
  const build = (level: string, pairs: Map<string, { from: string; to: string; items: Item[] }>, decl: { rel: Declared; from: string; to: string }[], allow: Declared[]) => {
    const found = new Map<string, { from: string; to: string; items: Item[]; declared: Declared[] }>();
    for (const p of pairs.values()) found.set(`${p.from}\t${p.to}`, { ...p, declared: [] });
    for (const { from, to, rel } of decl) {
      const k = `${from}\t${to}`;
      if (!found.has(k)) {
        const matchingEvidence = [...pairs.values()]
          .filter((p) => covers(from, p.from) && covers(to, p.to))
          .flatMap((p) => p.items);
        found.set(k, { from, to, declared: [], items: matchingEvidence });
      }
      found.get(k)!.declared.push(rel);
    }
    for (const { from, to, items, declared } of found.values()) {
      const via = declared.length ? [] : allow.filter((d) => covers(d.from, from) && covers(d.to, to));
      const cls: ReflexionClass = declared.length ? (items.length ? "convergence" : "absence") : via.length ? "convergence" : "divergence";
      levels[level].push({ level, from, to, declared, via, ...summarize(items), class: cls, fromTitle: title(from), toTitle: title(to) });
    }
    levels[level].sort((a, b) => REFLEXION_CLASSES.indexOf(a.class) - REFLEXION_CLASSES.indexOf(b.class) || b.total - a.total || a.from.localeCompare(b.from));
  };
  build("component", deps, declared.filter((d) => isComponentRule(d, lift)).map((d) => ({ rel: d, from: d.from, to: d.to })), declared);
  const contPairs = new Map<string, { from: string; to: string; items: Item[] }>();
  for (const d of deps.values()) {
    const a = lift(d.from), b = lift(d.to);
    if (a === b) continue;
    const k = `${a}\t${b}`;
    (contPairs.get(k) ?? contPairs.set(k, { from: a, to: b, items: [] }).get(k)!).items.push(...d.items);
  }
  const liftedDecl = declared.map((d) => ({ rel: d, from: lift(d.from), to: lift(d.to) })).filter((d) => d.from !== d.to);
  build("container", contPairs, liftedDecl, declared.filter((d) => !isComponentRule(d, lift)));

  const strict: string[] = cfg.strict === true ? ["divergence", "absence"] : Array.isArray(cfg.strict) ? cfg.strict : [];
  const warnings: { class: ReflexionClass; level: string; text: string }[] = [], problems: string[] = [];
  for (const row of [...levels.container!, ...levels.component!]) {
    if (row.class === "convergence" || (row.class === "divergence" && row.weak && weakRule === "allow")) continue;
    const ex = row.items[0];
    const msg = row.class === "divergence"
      ? `reflexion divergence (${row.level}): ${row.from} -> ${row.to} is not declared; ${row.total} dependencies${row.typeOnly ? " (types only)" : ""}, e.g. ${ex.file}:${ex.line} ${ex.detail}`
      : `reflexion absence (${row.level}): declared ${row.from} -> ${row.to}${row.declared[0].title ? ` '${row.declared[0].title}'` : ""} has no dependency in the code`;
    if (strict.includes(row.class)) problems.push(msg); else warnings.push({ class: row.class, level: row.level, text: msg });
  }
  const counts: Record<string, Record<string, number>> = Object.fromEntries(Object.keys(levels).map((l) => [l, Object.fromEntries(REFLEXION_CLASSES.map((c) => [c, levels[l].filter((r) => r.class === c).length]))]));
  for (const l of Object.keys(levels)) counts[l].weak = levels[l].filter((r) => r.weak).length;
  return { head, weakRule, strict, counts, declared: declared.length, unchecked, levels, warnings, problems, bound: [...bound] };
}

function isComponentRule(d: { from: string; to: string }, lift: (k: string) => string) {
  return lift(d.from) !== d.from || lift(d.to) !== d.to;
}

export function reflexionText(r: Reflexion, { level, cls, evidence = 5 }: { level?: "container" | "component"; cls?: ReflexionClass; evidence?: number } = {}) {
  const L: string[] = [];
  L.push(`reflexion @ ${r.head.slice(0, 8)}: ${r.declared} declared relations checked against the code, ${r.unchecked.length} not checkable; weak edges ${r.weakRule === "allow" ? "count as present, weak divergences do not warn" : "warn"}`);
  for (const l of level ? [level] : ["container", "component"]) {
    const c = r.counts[l];
    L.push(`\n${l} level: ${c.convergence} convergences, ${c.divergence} divergences, ${c.absence} absences (${c.weak} weak)`);
    for (const row of r.levels[l].filter((x) => !cls || x.class === cls)) {
      const kinds = Object.entries(row.byKind).map(([k, n]) => `${EDGES[k as EdgeKind]} ×${n}`).join(", ");
      const why = row.declared.length ? `declared '${row.declared[0].title}'` : row.via.length ? `allowed by ${row.via[0].from} -> ${row.via[0].to}` : "not declared";
      L.push(`  ${row.class.padEnd(11)} ${row.from} -> ${row.to}  [${why}]${row.total ? `  ${kinds}${row.weak ? "  WEAK" : ""}` : ""}`);
      for (const i of row.items.slice(0, evidence)) L.push(`      ${i.file}:${i.line}  ${i.detail}`);
      if (row.total > evidence && evidence) L.push(`      … ${row.total - evidence} more`);
    }
  }
  if (r.unchecked.length && !cls) {
    L.push(`\nnot checkable (bind an end outside the code in atlas.json reflexion.bind to check it):`);
    for (const u of r.unchecked) L.push(`  ${u.from} -> ${u.to} '${u.title}': ${u.reason}`);
  }
  return L.join("\n");
}
