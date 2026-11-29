// Reflexion models (Murphy, Notkin and Sullivan, 1995): compare the architecture a person declared with
// the dependencies the code has.
//
//   declared   the hand-owned relations in content/model/*.c4 (everything except *.generated.c4)
//   mapping    which model element owns each code file: atlas.json `model.containers` / `model.components`,
//              as `atlas analyze` applied them (facts/model-map.json), plus atlas.json `reflexion.bind` for
//              elements outside the code, such as an external system or a store, bound to the external
//              packages the code imports or the external Effect services it yields:
//              "reflexion": {"bind": [{"element": "paymentsApi", "imports": ["^stripe$"], "services": ["^HttpClient\\."]}]}
//   actual     file imports (facts/files.json), declaration references (facts/graph.json) and, for Effect
//              code, service dependencies (facts/units.json): code that yields a service depends on the
//              layer that provides it, even when nothing imports that layer's file
//
// Every pair of elements, at the component level and lifted to containers, is a convergence (declared
// and present), a divergence (present, not declared) or an absence (declared, not present). A relation
// declared between ancestors allows the pairs below it (hierarchical reflexion, Koschke and Simon 2003):
// `a -> b` allows `a.x -> b.y`, and lifts to the containers of its ends.
//
// Weak edges: a pair whose only evidence is type-only (`import type`, references in type positions) and
// comes from a single file pair is weak. It is a dependency, so it satisfies a declared relation (no
// absence), but a weak divergence is listed without a warning unless `reflexion.weak` is "warn".
// `reflexion.strict`: true (or ["divergence", "absence"]) turns the warnings into check problems.
import path from "node:path";
import * as Effect from "effect/Effect";
import { exists, likec4, listFiles, makeDirectory, readJSON, readText, writeJSON, type Atlas, type Facts } from "./io.ts";
import { AtlasError, fail, type AtlasConfig } from "./util.ts";
import { REFLEXION_CLASSES, providers as providersOf } from "./facts.ts";

interface Item { kind: string; file: string; line: number; target?: string; targetLine?: number; detail: string }
interface Declared { id: string; from: string; to: string; title: string; source: string; evidence: string; declaredAs?: string }
export interface ReflexionRow {
  level: string; from: string; to: string; declared: Declared[]; via: Declared[]; total: number; byKind: Record<string, number>; files: number; filePairs: number;
  typeOnly: boolean; weak: boolean; items: Item[]; class: ReflexionClass; fromTitle: string; toTitle: string;
}
export type Reflexion = ReturnType<typeof reflexion>;

type ReflexionClass = (typeof REFLEXION_CLASSES)[number];
const MAX_ITEMS = 200;

/** Exports the LikeC4 model to build/likec4-model.json (as `atlas check` does) and returns it, or null. */
export const exportModel = (atlas: Atlas) => Effect.gen(function* () {
  const mdir = atlas.content("model");
  if (!(yield* listFiles(mdir, ".c4")).length) return null;
  const out = atlas.build("likec4-model.json");
  yield* makeDirectory(path.dirname(out));
  const x = yield* likec4(["export", "json", "-o", out, mdir]);
  if (x.code !== 0) return yield* new AtlasError({ message: `likec4 export json failed: ${(x.stderr || x.stdout).slice(-600)}` });
  return yield* readJSON(out);
});

type ReflexionFacts = Pick<Facts, "head" | "files" | "owner" | "graph" | "units"> & { generated: string[] };

export const loadGenerated = (atlas: Atlas) => Effect.flatMap(listFiles(atlas.content("model"), ".generated.c4"), (fs) => Effect.forEach(fs, readText));

export const writeReflexion = (atlas: Atlas, model: unknown, facts: Facts) => Effect.gen(function* () {
  if (!(yield* exists(atlas.facts("model-map.json")))) return yield* new AtlasError({ message: "facts/model-map.json is missing; run `atlas analyze` first" });
  const r = reflexion(atlas.config, model, { ...facts, generated: yield* loadGenerated(atlas) });
  yield* writeJSON(atlas.build("reflexion.json"), r);
  return r;
});

export function reflexion(config: AtlasConfig, model: any, { head, files, owner, graph, units, generated: generatedC4 }: ReflexionFacts) {
  const cfg = config.reflexion ?? {};
  const elements = model?.elements ?? {};
  const title = (id: string): string => elements[id]?.title ?? id;

  // --- Mapping -------------------------------------------------------------------------------------
  const keyOf = (f: string) => (owner[f] && !files[f]?.test ? `system.${owner[f]}` : null);
  const code = new Set(Object.values(owner).flatMap((k) => [`system.${k}`, `system.${k.split(".")[0]}`]));
  const binds = (cfg.bind ?? []).map((b) => ({ element: b.element, imports: (b.imports ?? []).map((r) => new RegExp(r)), services: (b.services ?? []).map((r) => new RegExp(r)) }));
  const bound = new Set(binds.map((b) => b.element));
  const lift = (k: string) => (code.has(k) ? k.split(".").slice(0, 2).join(".") : k);
  const covers = (anc: string, k: string) => k === anc || k.startsWith(anc + ".");
  const checkable = (e: string) => bound.has(e) || [...code].some((k) => covers(e, k));

  // --- Actual dependencies -------------------------------------------------------------------------
  const deps = new Map<string, { from: string; to: string; items: Item[] }>();
  const add = (a: string | null, b: string | null, item: Item) => {
    if (!a || !b || a === b) return;
    const k = `${a}\t${b}`;
    (deps.get(k) ?? deps.set(k, { from: a, to: b, items: [] }).get(k)!).items.push(item);
  };
  for (const [f, r] of Object.entries(files)) {
    const a = keyOf(f);
    if (!a) continue;
    for (const i of r.imports) {
      if (i.file) add(a, keyOf(i.file), { kind: i.typeOnly ? "type-import" : "import", file: f, line: i.line ?? 1, target: i.file, detail: `imports ${(i.names ?? []).slice(0, 4).join(", ")} from ${i.spec}` });
      else if (i.external) for (const b of binds) if (b.imports.some((re) => re.test(i.spec))) add(a, b.element, { kind: i.typeOnly ? "type-import" : "external-import", file: f, line: i.line ?? 1, detail: `imports ${i.spec}` });
    }
  }
  for (const r of graph.refs) {
    const fa = graph.decls[r.from]?.file, fb = graph.decls[r.to]?.file;
    if (!fa || !fb || fa === fb) continue;
    add(keyOf(fa), keyOf(fb), { kind: r.kind === "type" ? "type-ref" : "ref", file: fa, line: r.line, target: fb, detail: `${graph.decls[r.from].name} uses ${graph.decls[r.to].name}${r.count > 1 ? ` (${r.count}×)` : ""}` });
  }
  if (units) {
    const layerById = new Map(units.layers.map((L) => [L.id, L]));
    const providers = new Map(units.services.map((s) => [s.id, providersOf(s)]));
    const svcName = new Map(units.services.map((s) => [s.id, s.name]));
    for (const u of units.uses) {
      const a = keyOf(u.file);
      if (u.to.startsWith("external:")) {
        const name = u.to.slice(9);
        for (const b of binds) if (b.services.some((re) => re.test(name))) add(a, b.element, { kind: "external-service", file: u.file, line: u.line, detail: `yields ${name}` });
        continue;
      }
      for (const p of providers.get(u.to) ?? []) {
        const file = layerById.get(p)?.file ?? p.split("#")[0];
        add(a, keyOf(file), { kind: "service", file: u.file, line: u.line, target: file, targetLine: layerById.get(p)?.start, detail: `yields ${svcName.get(u.to)}, provided by ${p.split("#")[1]}` });
      }
    }
  }

  // --- Declared relations --------------------------------------------------------------------------
  const generated = new Set<string>();
  for (const text of generatedC4) {
    for (const m of text.matchAll(/^\s*([\w.]+)\s+-(?:\[[\w-]+\])?>\s+([\w.]+)\s+'((?:[^'\\]|\\.)*)'/gm)) generated.add(`${m[1]}\t${m[2]}\t${m[3].replace(/\\(.)/g, "$1")}`);
  }
  const declared: Declared[] = [], unchecked: (Declared & { reason: string })[] = [];
  for (const [id, r] of Object.entries<any>(model?.relations ?? {})) {
    const from = r.source?.model ?? r.source, to = r.target?.model ?? r.target;
    if (generated.has(`${from}\t${to}\t${r.title ?? ""}`)) continue;
    // An element nested below a code component (a framework unit) is checked as that component.
    const asCode = (e: string) => (checkable(e) ? e : [...code].filter((k) => e.startsWith(k + ".")).sort((x, y) => y.length - x.length)[0] ?? e);
    const d: Declared = { id, from: asCode(from), to: asCode(to), title: r.title ?? "", source: r.metadata?.source ?? "", evidence: r.metadata?.evidence ?? "" };
    if (d.from !== from || d.to !== to) d.declaredAs = `${from} -> ${to}`;
    if (d.from === d.to) { unchecked.push({ ...d, from, to, reason: `both ends are inside ${d.from}` }); continue; }
    const bad = [d.from, d.to].filter((e) => !checkable(e));
    if (bad.length) unchecked.push({ ...d, from, to, reason: `${bad.join(" and ")} ${bad.length > 1 ? "are" : "is"} neither mapped to code nor bound in reflexion.bind` });
    else declared.push(d);
  }

  // --- Classification ------------------------------------------------------------------------------
  const weakRule = cfg.weak === "warn" ? "warn" : "allow";
  const summarize = (items: Item[]) => {
    const byKind: Record<string, number> = {};
    for (const i of items) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
    const typeOnly = items.every((i) => i.kind.startsWith("type-"));
    const filePairs = new Set(items.map((i) => `${i.file}\t${i.target ?? ""}`)).size;
    const sorted = [...items].sort((x, y) => rank(x) - rank(y) || x.file.localeCompare(y.file) || x.line - y.line);
    return { total: items.length, byKind, files: new Set(items.map((i) => i.file)).size, filePairs, typeOnly, weak: items.length > 0 && typeOnly && filePairs <= 1, items: sorted.slice(0, MAX_ITEMS) };
  };
  const rank = (i: Item) => ["service", "import", "external-service", "external-import", "ref", "type-import", "type-ref"].indexOf(i.kind);
  const levels: Record<string, ReflexionRow[]> = { component: [], container: [] };
  const build = (level: string, pairs: Map<string, { from: string; to: string; items: Item[] }>, decl: { rel: Declared; from: string; to: string }[], allow: Declared[]) => {
    const found = new Map<string, { from: string; to: string; items: Item[]; declared: Declared[] }>();
    for (const p of pairs.values()) found.set(`${p.from}\t${p.to}`, { ...p, declared: [] });
    for (const d of decl) {
      const k = `${d.from}\t${d.to}`;
      // Present when any dependency below the declared ends exists at this level.
      if (!found.has(k)) found.set(k, { from: d.from, to: d.to, declared: [], items: [...pairs.values()].filter((p) => covers(d.from, p.from) && covers(d.to, p.to)).flatMap((p) => p.items) });
      found.get(k)!.declared.push(d.rel);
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

  // --- Warnings ------------------------------------------------------------------------------------
  const strict: string[] = cfg.strict === true ? ["divergence", "absence"] : Array.isArray(cfg.strict) ? cfg.strict : [];
  const warnings: { kind: string; text: string }[] = [], problems: string[] = [];
  for (const row of [...levels.container!, ...levels.component!]) {
    if (row.class === "convergence" || (row.class === "divergence" && row.weak && weakRule === "allow")) continue;
    const ex = row.items[0];
    const msg = row.class === "divergence"
      ? `reflexion divergence (${row.level}): ${row.from} -> ${row.to} is not declared; ${row.total} dependencies${row.typeOnly ? " (types only)" : ""}, e.g. ${ex.file}:${ex.line} ${ex.detail}`
      : `reflexion absence (${row.level}): declared ${row.from} -> ${row.to}${row.declared[0].title ? ` '${row.declared[0].title}'` : ""} has no dependency in the code`;
    if (strict.includes(row.class)) problems.push(msg); else warnings.push({ kind: `${row.class} (${row.level})`, text: msg });
  }
  const counts: Record<string, Record<string, number>> = Object.fromEntries(Object.keys(levels).map((l) => [l, Object.fromEntries(REFLEXION_CLASSES.map((c) => [c, levels[l].filter((r) => r.class === c).length]))]));
  for (const l of Object.keys(levels)) counts[l].weak = levels[l].filter((r) => r.weak).length;
  return { head, weakRule, strict, counts, declared: declared.length, unchecked, levels, warnings, problems, bound: [...bound] };
}

// A declared relation belongs to the component table unless both ends are containers.
function isComponentRule(d: { from: string; to: string }, lift: (k: string) => string) {
  return lift(d.from) !== d.from || lift(d.to) !== d.to;
}

/** Text for `atlas reflexion`. */
export function reflexionText(r: Reflexion, { level, cls, evidence = 5 }: { level?: string; cls?: string; evidence?: number } = {}) {
  if (level && !r.levels[level]) fail(`--level must be container or component`);
  if (cls && !REFLEXION_CLASSES.includes(cls as ReflexionClass)) fail(`--class must be one of ${REFLEXION_CLASSES.join(", ")}`);
  const L: string[] = [];
  L.push(`reflexion @ ${r.head.slice(0, 8)}: ${r.declared} declared relations checked against the code, ${r.unchecked.length} not checkable; weak edges ${r.weakRule === "allow" ? "count as present, weak divergences do not warn" : "warn"}`);
  for (const l of level ? [level] : ["container", "component"]) {
    const c = r.counts[l];
    L.push(`\n${l} level: ${c.convergence} convergences, ${c.divergence} divergences, ${c.absence} absences (${c.weak} weak)`);
    for (const row of r.levels[l].filter((x) => !cls || x.class === cls)) {
      const kinds = Object.entries(row.byKind).map(([k, n]) => `${n} ${k}`).join(", ");
      const why = row.declared.length ? `declared '${row.declared[0].title}'` : row.via.length ? `allowed by ${row.via[0].from} -> ${row.via[0].to}` : "not declared";
      L.push(`  ${row.class.padEnd(11)} ${row.from} -> ${row.to}  [${why}]${row.total ? `  ${kinds}${row.weak ? "  WEAK" : ""}` : ""}`);
      for (const i of row.items.slice(0, evidence)) L.push(`      ${i.file}:${i.line}  ${i.kind}: ${i.detail}`);
      if (row.total > evidence && evidence) L.push(`      … ${row.total - evidence} more`);
    }
  }
  if (r.unchecked.length && !cls) {
    L.push(`\nnot checkable (an end is outside the code; bind it in atlas.json reflexion.bind to check it):`);
    for (const u of r.unchecked) L.push(`  ${u.from} -> ${u.to} '${u.title}'`);
  }
  return L.join("\n");
}
