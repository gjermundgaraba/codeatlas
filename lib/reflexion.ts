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
import { listFiles, makeDirectory, readJSON, readText, run, writeJSON, type Atlas } from "./io.ts";
import { AtlasError, ROOT, fail, type AtlasConfig } from "./util.ts";
import type { Files, Graph, Units } from "./facts.ts";

interface Item { kind: string; file: string; line: number; target?: string; targetLine?: number; detail: string }
interface Declared { id: string; from: string; to: string; title: string; source: string; evidence: string; declaredAs?: string }
export interface ReflexionRow {
  level: string; from: string; to: string; declared: Declared[]; via: Declared[]; total: number; byKind: Record<string, number>; files: number; filePairs: number;
  typeOnly: boolean; weak: boolean; items: Item[]; class?: string; fromTitle?: string; toTitle?: string;
}
export type Reflexion = ReturnType<typeof reflexion>;

export const CLASSES = ["convergence", "divergence", "absence"];
const MAX_ITEMS = 200;

/** Exports the LikeC4 model to build/likec4-model.json (as `atlas check` does) and returns it, or null. */
export const exportModel = (atlas: Atlas) => Effect.gen(function* () {
  const mdir = atlas.content("model");
  if (!(yield* listFiles(mdir, ".c4")).length) return null;
  const out = atlas.build("likec4-model.json");
  yield* makeDirectory(path.dirname(out));
  const x = yield* run(path.join(ROOT, "node_modules/.bin/likec4"), ["export", "json", "-o", out, mdir], { env: { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined } });
  if (x.code !== 0) return yield* new AtlasError({ message: `likec4 export json failed: ${(x.stderr || x.stdout).slice(-600)}` });
  return yield* readJSON(out);
});

interface ReflexionFacts { head: string; files: Files; owner: Record<string, string>; graph: Graph; units: Units | null; generated: string[] }

/** Runs the comparison and writes build/reflexion.json. */
export const writeReflexion = (atlas: Atlas, model: unknown) => Effect.gen(function* () {
  const owner = yield* readJSON(atlas.facts("model-map.json"), null);
  if (!owner) return yield* new AtlasError({ message: "facts/model-map.json is missing; run `atlas analyze` first" });
  const generated = yield* Effect.forEach(yield* listFiles(atlas.content("model"), ".generated.c4"), readText);
  const r = reflexion(atlas.config, model, {
    head: (yield* readText(atlas.facts("head.txt"))).trim(),
    files: yield* readJSON(atlas.facts("files.json"), {}),
    owner,
    graph: yield* readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] }),
    units: yield* readJSON(atlas.facts("units.json"), null),
    generated,
  });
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
  const lift = (k: string) => (code.has(k) && k.startsWith("system.") ? k.split(".").slice(0, 2).join(".") : k);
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
    for (const i of r.imports ?? []) {
      if (i.file) add(a, keyOf(i.file), { kind: i.typeOnly ? "type-import" : "import", file: f, line: i.line ?? 1, target: i.file, detail: `imports ${(i.names ?? []).slice(0, 4).join(", ")} from ${i.spec}` });
      else if (i.external) for (const b of binds) if (b.imports.some((re) => re.test(i.spec))) add(a, b.element, { kind: i.typeOnly ? "type-import" : "external-import", file: f, line: i.line ?? 1, detail: `imports ${i.spec}` });
    }
  }
  for (const r of graph.refs ?? []) {
    const fa = graph.decls[r.from]?.file, fb = graph.decls[r.to]?.file;
    if (!fa || !fb || fa === fb) continue;
    add(keyOf(fa), keyOf(fb), { kind: r.kind === "type" ? "type-ref" : "ref", file: fa, line: r.line, target: fb, detail: `${graph.decls[r.from].name} uses ${graph.decls[r.to].name}${r.count > 1 ? ` (${r.count}×)` : ""}` });
  }
  if (units) {
    const layerById = new Map(units.layers.map((L) => [L.id, L]));
    const providers = new Map(units.services.map((s) => [s.id, [...s.providedBy, ...(s.providedInline ?? [])]]));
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
    return { total: items.length, byKind, files: new Set(items.map((i) => i.file)).size, filePairs, typeOnly, weak: typeOnly && filePairs <= 1, items: sorted.slice(0, MAX_ITEMS) };
  };
  const rank = (i: Item) => ["service", "import", "external-service", "external-import", "ref", "type-import", "type-ref"].indexOf(i.kind);
  const levels: Record<string, ReflexionRow[]> = { component: [], container: [] };
  const build = (level: string, pairs: Map<string, Item[]>, decl: { rel: Declared; from: string; to: string }[], allow: Declared[]) => {
    // pairs: Map "a\tb" -> items; decl: [{ rel, from, to }] at this level
    const rows = new Map<string, ReflexionRow>();
    for (const [k, items] of pairs) {
      const [from, to] = k.split("\t");
      rows.set(k, { level, from, to, declared: [], via: [], ...summarize(items) });
    }
    for (const d of decl) {
      const k = `${d.from}\t${d.to}`;
      if (!rows.has(k)) {
        // Present when any dependency below the declared ends exists at this level.
        const items = [...pairs].filter(([pk]) => { const [a, b] = pk.split("\t"); return covers(d.from, a) && covers(d.to, b); }).flatMap(([, it]) => it);
        rows.set(k, { level, from: d.from, to: d.to, declared: [], via: [], ...summarize(items), total: items.length });
      }
      rows.get(k)!.declared.push(d.rel);
    }
    for (const row of rows.values()) {
      if (row.declared.length) row.class = row.total ? "convergence" : "absence";
      else {
        row.via = allow.filter((d) => covers(d.from, row.from) && covers(d.to, row.to));
        row.class = row.via.length ? "convergence" : "divergence";
      }
      row.fromTitle = title(row.from); row.toTitle = title(row.to);
      levels[level].push(row);
    }
    levels[level].sort((a, b) => CLASSES.indexOf(a.class!) - CLASSES.indexOf(b.class!) || b.total - a.total || a.from.localeCompare(b.from));
  };
  const compPairs = new Map([...deps].map(([k, d]) => [k, d.items]));
  build("component", compPairs, declared.filter((d) => isComponentRule(d, lift)).map((d) => ({ rel: d, from: d.from, to: d.to })), declared);
  const contPairs = new Map<string, Item[]>();
  for (const d of deps.values()) {
    const a = lift(d.from), b = lift(d.to);
    if (a === b) continue;
    const k = `${a}\t${b}`;
    contPairs.set(k, [...(contPairs.get(k) ?? []), ...d.items]);
  }
  const liftedDecl = declared.map((d) => ({ rel: d, from: lift(d.from), to: lift(d.to) })).filter((d) => d.from !== d.to);
  build("container", contPairs, liftedDecl, declared.filter((d) => !isComponentRule(d, lift)));

  // --- Warnings ------------------------------------------------------------------------------------
  const strict: string[] = cfg.strict === true ? ["divergence", "absence"] : Array.isArray(cfg.strict) ? cfg.strict : [];
  const warnings: string[] = [], problems: string[] = [];
  for (const row of [...levels.container!, ...levels.component!]) {
    if (row.class === "convergence" || (row.class === "divergence" && row.weak && weakRule === "allow")) continue;
    const ex = row.items[0];
    const msg = row.class === "divergence"
      ? `reflexion divergence (${row.level}): ${row.from} -> ${row.to} is not declared; ${row.total} dependencies${row.typeOnly ? " (types only)" : ""}, e.g. ${ex.file}:${ex.line} ${ex.detail}`
      : `reflexion absence (${row.level}): declared ${row.from} -> ${row.to}${row.declared[0].title ? ` '${row.declared[0].title}'` : ""} has no dependency in the code`;
    (strict.includes(row.class!) ? problems : warnings).push(msg);
  }
  const counts: Record<string, Record<string, number>> = Object.fromEntries(Object.keys(levels).map((l) => [l, Object.fromEntries(CLASSES.map((c) => [c, levels[l].filter((r) => r.class === c).length]))]));
  for (const l of Object.keys(levels)) counts[l].weak = levels[l].filter((r) => r.weak && r.total).length;
  return { head, weakRule, strict, counts, declared: declared.length, unchecked, levels, warnings, problems, bound: [...bound] };
}

// A declared relation belongs to the component table unless both ends are containers.
function isComponentRule(d: { from: string; to: string }, lift: (k: string) => string) {
  return lift(d.from) !== d.from || lift(d.to) !== d.to;
}

/** Text for `atlas reflexion`. */
export function reflexionText(r: Reflexion, { level, cls, evidence = 5 }: { level?: string; cls?: string; evidence?: number } = {}) {
  if (level && !r.levels[level]) fail(`--level must be container or component`);
  if (cls && !CLASSES.includes(cls)) fail(`--class must be one of ${CLASSES.join(", ")}`);
  const L: string[] = [];
  L.push(`reflexion @ ${r.head.slice(0, 8)}: ${r.declared} declared relations checked against the code, ${r.unchecked.length} not checkable; weak edges ${r.weakRule === "allow" ? "count as present, weak divergences do not warn" : "warn"}`);
  for (const l of level ? [level] : ["container", "component"]) {
    const c = r.counts[l];
    L.push(`\n${l} level: ${c.convergence} convergences, ${c.divergence} divergences, ${c.absence} absences (${c.weak} weak)`);
    for (const row of r.levels[l].filter((x) => !cls || x.class === cls)) {
      const kinds = Object.entries(row.byKind).map(([k, n]) => `${n} ${k}`).join(", ");
      const why = row.declared.length ? `declared '${row.declared[0].title}'` : row.via.length ? `allowed by ${row.via[0].from} -> ${row.via[0].to}` : "not declared";
      L.push(`  ${row.class!.padEnd(11)} ${row.from} -> ${row.to}  [${why}]${row.total ? `  ${kinds}${row.weak ? "  WEAK" : ""}` : ""}`);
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
