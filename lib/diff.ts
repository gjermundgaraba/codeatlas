import path from "node:path";
import * as Effect from "effect/Effect";
import type * as Types from "effect/Types";
import { plural } from "./util.ts";
import { exec, exists, gitIn, makeDirectory, makeTempDirectory, readJSON, readText, writeJSON, type Atlas } from "./io.ts";
import { loadFacts } from "./load-facts.ts";
import { loadClaims } from "./content.ts";
import { analyzeGraph } from "./analyze/graph.ts";
import { gitSignals } from "./analyze/git-signals.ts";
import { writeOwners } from "./analyze/model.ts";
import { cycles, layerOrder, lift } from "./digraph.ts";
import { EDGES, importGraph } from "./edges.ts";
import { parseRules, ruleFacts, runRules, violationLabel } from "./rules.ts";
import { OUTSIDE, type Change, type Decl, type FileEdge } from "./facts.ts";
import { reflexion, type ReflexionRow } from "./reflexion.ts";
import { changeDiagram, type Mark } from "./change-diagram.ts";
import { blast } from "./blast.ts";

const COUPLING_MIN = 50;
const PARTNERS = 10;

type Snapshot = Effect.Success<ReturnType<typeof snapshot>>;
type Range = readonly [number, number];
type ChangedFile = Types.DeepMutable<Change["files"][number]>;
type CompChange = Types.Mutable<Change["components"][number]>;

export const diff = (atlas: Atlas, range: string, { id, title }: { id?: string | undefined; title?: string | undefined } = {}) => Effect.scoped(Effect.gen(function* () {
  const [baseArg, headArg] = range.includes("..") ? range.split(/\.\.\.?/) : [range, "HEAD"];
  const head = (yield* atlas.git("rev-parse", "--verify", `${headArg || "HEAD"}^{commit}`)).trim();
  const base = (yield* (range.includes("...") ? atlas.git("merge-base", baseArg || "HEAD", head) : atlas.git("rev-parse", "--verify", `${baseArg || "HEAD"}^{commit}`))).trim();
  const tmp = yield* makeTempDirectory("atlas-diff-");
  const B = yield* snapshot(atlas, base, path.join(tmp, "base")), H = yield* snapshot(atlas, head, path.join(tmp, "head"));
  return yield* compare(atlas, B, H, { base, head, id: id ?? `${base.slice(0, 7)}-${head.slice(0, 7)}`, title: title ?? (yield* atlas.git("log", "-1", "--format=%s", head)).trim() });
}));

const snapshot = (atlas: Atlas, rev: string, dir: string) => Effect.gen(function* () {
  const repo = path.join(dir, "repo"), factsDir = path.join(dir, "facts");
  yield* exec("git", ["clone", "-q", "--shared", "--no-checkout", atlas.target, repo]);
  yield* exec("git", ["-C", repo, "checkout", "-q", "--detach", rev]);
  yield* makeDirectory(factsDir);
  const a: Atlas = { ...atlas, target: repo, git: gitIn(repo), facts: (...p: string[]) => path.join(factsDir, ...p), build: (...p: string[]) => path.join(dir, "build", ...p) };
  const { files, inScope } = yield* analyzeGraph(a);
  const { owner: fileOwner } = yield* writeOwners(a, files, inScope);
  const facts = yield* loadFacts(a);
  return { a, rev, ...facts, fileOwner, rules: ruleFacts(facts) };
});

const compare = (atlas: Atlas, B: Snapshot, H: Snapshot, { base, head, id, title }: { base: string; head: string; id: string; title: string }) => Effect.gen(function* () {
  const status = new Map((yield* atlas.git("diff", "--name-status", "-M", base, head)).split("\n").filter(Boolean).map((l) => { const [s, ...p] = l.split("\t"); return [p.at(-1)!, s[0]] as const; }));
  const files: ChangedFile[] = [];
  for (const line of (yield* atlas.git("diff", "--numstat", "-M", base, head)).split("\n").filter(Boolean)) {
    const [add, del, ...rest] = line.split("\t");
    const p = rest.join("\t");
    const m = p.match(/^(.*)\{(.*) => (.*)\}(.*)$/) ?? p.match(/^()(.*) => (.*)()$/);
    const from = m ? (m[1] + m[2] + m[4]).replace(/\/\//g, "/") : p, to = m ? (m[1] + m[3] + m[4]).replace(/\/\//g, "/") : p;
    files.push({ path: to, from: from !== to ? from : undefined, change: status.get(to) === "A" ? "added" : status.get(to) === "D" ? "removed" : "edited", added: +add || 0, removed: +del || 0, binary: add === "-", hunks: [] });
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  let cur: ChangedFile | undefined;
  for (const line of (yield* atlas.git("diff", "-U0", "-M", "--no-color", base, head)).split("\n")) {
    const f = line.match(/^\+\+\+ b\/(.*)$/);
    if (f) { cur = byPath.get(f[1]); continue; }
    const d = line.match(/^diff --git a\/(.*) b\/(.*)$/);
    if (d) { cur = byPath.get(d[2]); continue; }
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (h && cur) cur.hunks.push({ old: [+h[1], +h[1] + (h[2] == null ? 1 : +h[2]) - 1], new: [+h[3], +h[3] + (h[4] == null ? 1 : +h[4]) - 1] });
  }
  const oldPath = (f: ChangedFile) => f.from ?? f.path;
  const touches = (a: number, b: number, [x, y]: Range) => (y >= x ? a <= y && b >= x : x >= a && x <= b);

  const decls: Types.Mutable<Change["decls"]> = [];
  const declsIn = Map.groupBy(Object.values(H.graph.decls).filter((d) => d.name !== "(top-level)"), (d) => d.file);
  const ownLines = (d: Decl, [x, y]: Range) => d.name !== "(top-level)" || Array.from({ length: Math.max(1, y - x + 1) }, (_, i) => x + i).some((l) => !declsIn.get(d.file)?.some((o) => l >= o.start && l <= o.end));
  for (const [k, d] of Object.entries(H.graph.decls)) {
    const f = byPath.get(d.file);
    if (!f) continue;
    const was = B.graph.decls[`${oldPath(f)}#${d.name}`];
    const change = !was ? "added" : f.hunks.some((h) => touches(d.start, d.end, h.new) && ownLines(d, h.new)) ? "edited" : null;
    if (change) { decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change, start: d.start, end: d.end }); }
  }
  const renamedFrom = new Map(files.filter((f) => f.from).map((f) => [f.from!, f.path]));
  for (const [k, d] of Object.entries(B.graph.decls)) {
    const now = renamedFrom.get(d.file) ?? d.file;
    if (byPath.has(now) && !H.graph.decls[`${now}#${d.name}`]) decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change: "removed", start: d.start, end: d.end, headFile: now });
  }

  const compEdges = (S: Snapshot) => {
    const m = new Map<string, { from: string; to: string; edges: FileEdge[] }>();
    for (const e of S.fileEdges) {
      if (S.files[e.from]?.test) continue;
      const a = S.owner[e.from], b = S.owner[e.to];
      if (!a || !b || a === b) continue;
      const k = `${a} -> ${b}`;
      (m.get(k) ?? m.set(k, { from: a, to: b, edges: [] }).get(k)!).edges.push(e);
    }
    return m;
  };
  type CompEdges = ReturnType<typeof compEdges>;
  const eB = compEdges(B), eH = compEdges(H);
  const edgeEv = (list: FileEdge[]) => { const e = list[0]; return { file: e.from, line: e.line, detail: `${e.from} ${EDGES.import} ${(e.names ?? []).slice(0, 3).join(", ") || "*"} from ${e.to}`, count: list.length }; };
  const edgesAdded = [...eH].filter(([k]) => !eB.has(k)).map(([, e]) => ({ from: e.from, to: e.to, ...edgeEv(e.edges) }));
  const edgesRemoved = [...eB].filter(([k]) => !eH.has(k)).map(([, e]) => ({ from: e.from, to: e.to, ...edgeEv(e.edges) }));
  const compOfFile = new Map<ChangedFile, string>();
  for (const f of files) { const c = H.fileOwner[f.path] ?? B.fileOwner[oldPath(f)]; if (c) compOfFile.set(f, c); }
  const comps = new Map<string, CompChange>();
  for (const [f, c] of compOfFile) {
    const x = comps.get(c) ?? { id: c, files: 0, added: 0, removed: 0, change: "edited" };
    x.files++; x.added += f.added; x.removed += f.removed;
    comps.set(c, x);
  }
  const headComps = new Set(Object.values(H.owner)), baseComps = new Set(Object.values(B.owner));
  for (const c of comps.values()) c.change = !baseComps.has(c.id) ? "added" : !headComps.has(c.id) ? "removed" : "edited";

  const blastRadius = blast(H, new Map([...files.map((f) => [f.path, f.change] as const), ...decls.map((d) => [d.id, d.change] as const)]));

  const compCycles = (S: Snapshot) => cycles(lift(importGraph(S.files, S.fileEdges, { types: false }), (f) => S.owner[f]));
  const baseCycles = new Set(compCycles(B).map((c) => c.join(",")));
  const cycleEdges = (c: readonly string[]) => H.fileEdges.filter((e) => !e.typeOnly && !H.files[e.from]?.test && c.includes(H.owner[e.from]) && c.includes(H.owner[e.to]) && H.owner[e.from] !== H.owner[e.to]);
  const allCycles = compCycles(H).filter((c) => !baseCycles.has(c.join(",")));

  let allRules: NonNullable<Change["risks"]["rulesBroken"]> | null = null;
  const rulesFile = atlas.content("rules.md");
  if (yield* exists(rulesFile)) {
    const text = yield* readText(rulesFile);
    const keys = (S: Snapshot) => new Map(runRules(S.rules, S.rev, parseRules(text)).rules.flatMap((r) => r.violations.map((v) => [`${r.id}\t${violationLabel(v)}`, { rule: r.id, statement: r.statement, ...v }])));
    const kb = keys(B);
    allRules = [...keys(H)].filter(([k]) => !kb.has(k)).map(([, v]) => ({ rule: v.rule, statement: v.statement, what: violationLabel(v), evidence: v.evidence.slice(0, 3) }));
  }

  let allDivergences: { from: string; to: string; items: ReflexionRow["items"] }[] | null = null;
  const model = yield* readJSON(atlas.build("likec4-model.json"), null);
  if (model) {
    const rows = (S: Snapshot) => { const r = reflexion(atlas.config, model, { ...S, head: S.rev }); return new Map(Object.values(r.levels).flat().filter((x) => !x.declared.length && !x.via.length && !x.weak).map((x) => [`${x.level}\t${x.from}\t${x.to}`, x])); };
    const rb = rows(B), ownerOf = (id: string) => H.fileOwner[id.split("#")[0]] ?? id;
    const items = new Set([...rows(H)].filter(([k]) => !rb.has(k)).flatMap(([, x]) => x.items));
    allDivergences = [...Map.groupBy(items, (i) => `${ownerOf(i.from)}>${ownerOf(i.to)}`).values()].map((is) => ({ from: ownerOf(is[0].from), to: ownerOf(is[0].to), items: is })).filter((d) => d.from !== d.to);
  }

  const { coupling } = yield* gitSignals(H.a.git, H.files, H.fileEdges, atlas.config.gitMonths);
  const changed = new Set(files.map((f) => f.path));
  const coChanges: Types.Mutable<Change["risks"]["missingPartners"]> = [];
  for (const c of coupling) {
    if (c.degree < COUPLING_MIN) continue;
    for (const [a, b] of [[c.entity, c.coupled], [c.coupled, c.entity]]) if (changed.has(a) && !changed.has(b) && H.files[b] !== undefined) coChanges.push({ changed: a, partner: b, degree: c.degree, shared: c.shared, imports: c.imports });
  }
  const partners = coChanges.sort((a, b) => b.degree - a.degree).slice(0, PARTNERS);

  const marks: Mark[] = [
    ...allCycles.map((c) => ({ of: c, risk: { kind: "cycle" } as const, ends: cycleEdges(c) })),
    ...(allRules ?? []).map((v) => ({ of: v, risk: { kind: "rule", rule: v.rule } as const, ends: v.evidence })),
    ...(allDivergences ?? []).map((d) => ({ of: d, risk: { kind: "undeclared" } as const, ends: d.items })),
  ];
  const { placed, ...drawing } = changeDiagram(B, H, { files, decls, components: [...comps.values()] }, marks, partners);
  const newCycles = allCycles.filter((c) => !placed.has(c));
  const rulesBroken = allRules && allRules.filter((v) => !placed.has(v));
  const divergences = allDivergences && allDivergences.filter((d) => !placed.has(d)).map((d) => ({ from: d.from, to: d.to, evidence: d.items.slice(0, 3).map((i) => ({ file: i.file, line: i.line, detail: i.detail })) }));
  const missingPartners = partners.filter((m) => !placed.has(m));

  let claims: Change["risks"]["staleClaims"] = null;
  const all = yield* loadClaims(atlas);
  if (all[0]?.head === base) {
    const oldHunks = new Map(files.map((f) => [oldPath(f), f.hunks.map((h) => h.old)]));
    claims = all.filter((c) => c.evidence.some((e) => "path" in e && oldHunks.get(e.path)?.some((h) => touches(e.start, e.end, h)))).map((c) => ({ id: c.id, page: c.page, claim: c.claim.slice(0, 200) }));
  }

  const order = layerOrder([...comps.keys()], lift(importGraph(H.files, H.fileEdges, { types: true }), (f) => H.owner[f]), (c) => [comps.get(c)!.files ? 0 : 1, c]);
  const filesByComp = order.map((c) => ({ component: c, files: files.filter((f) => compOfFile.get(f) === c).map((f) => f.path) }));
  const other = files.filter((f) => !compOfFile.has(f)).map((f) => f.path);
  if (other.length) filesByComp.push({ component: OUTSIDE, files: other });

  const result: Change = {
    id, base, head, title, date: (yield* atlas.git("log", "-1", "--format=%cI", head)).trim(), commits: +(yield* atlas.git("rev-list", "--count", `${base}..${head}`)).trim(),
    files, decls, components: [...comps.values()], ...drawing, edgesAdded, edgesRemoved,
    blast: blastRadius,
    risks: { newCycles, rulesBroken, divergences, missingPartners, staleClaims: claims },
    review: filesByComp,
  };
  yield* writeJSON(atlas.facts("changes", `${id}.json`), result);
  return result;
});

export const lineTotals = (r: Change) => ({ plus: r.files.reduce((a, f) => a + f.added, 0), minus: r.files.reduce((a, f) => a + f.removed, 0) });

const summary = (r: Change) => {
  const { plus, minus } = lineTotals(r);
  return `${r.base.slice(0, 8)}..${r.head.slice(0, 8)}: ${plural(r.commits, "commit")}, ${plural(r.files.length, "file")} (+${plus} −${minus}), ${plural(r.decls.length, "declaration")} changed, ${plural(r.components.length, "component")} touched`;
};

const risks = (r: Change) => {
  const k = r.risks, L: string[] = [];
  for (const e of r.diagram.edges) for (const x of e.risks) L.push(`${x.kind === "rule" ? `breaks rule ${x.rule}` : x.kind === "cycle" ? "closes a new cycle" : "dependency the model does not declare"}: ${e.from} -> ${e.to}  (${e.file}:${e.line})`);
  for (const n of r.diagram.nodes) if (n.kind === "partner") for (const w of n.with) L.push(`${w.changed} changed without ${n.id} (together in ${w.degree}% of their commits${w.imports ? "" : ", no import between them"})`);
  for (const c of k.newCycles) L.push(`new cycle ${c.join(" <-> ")}`);
  for (const v of k.rulesBroken ?? []) L.push(`rule ${v.rule} newly broken: ${v.what}`);
  for (const d of k.divergences ?? []) L.push(`dependency the model does not declare: ${d.from} -> ${d.to}${d.evidence[0] ? `  (${d.evidence[0].file}:${d.evidence[0].line})` : ""}`);
  for (const m of k.missingPartners) L.push(`${m.changed} changed without ${m.partner} (together in ${m.degree}% of their commits${m.imports ? "" : ", no import between them"})`);
  if (k.staleClaims?.length) L.push(`${plural(k.staleClaims.length, "atlas claim")} cite lines this change edits`);
  return L;
};

export function diffText(r: Change) {
  const L = [r.title, r.headline, `diff ${summary(r)}`];
  for (const c of r.components) L.push(`  ${c.change.padEnd(7)} ${c.id}  ${plural(c.files, "file")} +${c.added} −${c.removed}`);
  for (const e of r.edgesAdded) L.push(`  new dependency ${e.from} -> ${e.to}  (${e.file}:${e.line})`);
  for (const e of r.edgesRemoved) L.push(`  removed dependency ${e.from} -> ${e.to}`);
  L.push(`blast: ${plural(r.blast.files, "other file")} use the change, reached from ${plural(r.blast.roots.length, "root")}${r.blast.roots.length ? ": " + r.blast.roots.slice(0, 6).map((x) => `${x.label} (${plural(x.steps, "step")})`).join(", ") : ""}`);
  for (const k of risks(r)) L.push(`risk: ${k}`);
  return L.join("\n");
}

export function diffMarkdown(r: Change) {
  const k = risks(r);
  return [`**${r.title}**`, "", r.headline, "", summary(r), "", ...(k.length ? k.map((x) => `- ⚠️ ${x}`) : ["No new cycles, broken rules, undeclared dependencies or missing co-change partners."]), ""].join("\n");
}
