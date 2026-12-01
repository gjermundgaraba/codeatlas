import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";
import { plural } from "./util.ts";
import { exec, exists, gitIn, makeDirectory, makeTempDirectory, readDecoded, readJSON, readText, writeJSON, type Atlas } from "./io.ts";
import { loadFacts } from "./load-facts.ts";
import { loadClaims } from "./content.ts";
import { analyzeGraph } from "./analyze/graph.ts";
import { gitSignals } from "./analyze/git-signals.ts";
import { writeOwners } from "./analyze/model.ts";
import { cycles, layerOrder, lift } from "./digraph.ts";
import { EDGES, depEdges, follows, importGraph } from "./edges.ts";
import { EvidenceRow, parseRules, ruleFacts, runRules, violationLabel } from "./rules.ts";
import type { FileEdge } from "./facts.ts";
import { reflexion } from "./reflexion.ts";

const COUPLING_MIN = 50;
const LIMIT = 40;

type Snapshot = Effect.Success<ReturnType<typeof snapshot>>;
type Range = readonly [number, number];
const Str = Schema.String, Num = Schema.Number, Strings = Schema.Array(Str), opt = Schema.optionalKey;
const Span = Schema.Tuple([Num, Num]);
const CompEdge = Schema.Struct({ from: Str, to: Str, file: Str, line: Num, detail: Str, count: Num });
const Change = Schema.Struct({
  id: Str, base: Str, head: Str, subject: Str, date: Str, commits: Num,
  files: Schema.Array(Schema.Struct({ path: Str, from: opt(Str), added: Num, removed: Num, binary: Schema.Boolean, hunks: Schema.Array(Schema.Struct({ old: Span, new: Span })) })),
  decls: Schema.Array(Schema.Struct({ id: Str, file: Str, name: Str, kind: Str, change: Str, start: Num, end: Num, headFile: opt(Str) })),
  components: Schema.Array(Schema.Struct({ id: Str, files: Num, added: Num, removed: Num, change: Str })),
  neighbors: Strings, edgesAdded: Schema.Array(CompEdge), edgesRemoved: Schema.Array(CompEdge), context: Schema.Array(CompEdge),
  blast: Schema.Struct({ files: Num, components: Schema.Record(Str, Num), entries: Schema.Array(Schema.Struct({ kind: Str, label: Str, file: Str, line: Num })) }),
  risks: Schema.Struct({
    newCycles: Schema.Array(Strings),
    rulesBroken: Schema.NullOr(Schema.Array(Schema.Struct({ rule: Str, statement: Str, what: Str, evidence: Schema.Array(EvidenceRow) }))),
    divergences: Schema.NullOr(Schema.Array(Schema.Struct({ level: Str, from: Str, to: Str, evidence: Schema.Array(Schema.Struct({ file: Str, line: Num, detail: Str })) }))),
    missingPartners: Schema.Array(Schema.Struct({ changed: Str, partner: Str, degree: Num, shared: Num, imports: Schema.Boolean })),
    staleClaims: Schema.NullOr(Schema.Array(Schema.Struct({ id: Str, page: Str, claim: Str }))),
  }),
  review: Schema.Array(Schema.Struct({ component: Str, files: Strings })),
});
export type Change = typeof Change.Type;
type ChangedFile = Types.DeepMutable<Change["files"][number]>;
type CompChange = Types.Mutable<Change["components"][number]>;

export const readChange = (atlas: Atlas, id: string) => readDecoded(Change, atlas.facts("changes", `${id}.json`), "rerun `atlas diff`");

export const diff = (atlas: Atlas, range: string, { id }: { id?: string } = {}) => Effect.scoped(Effect.gen(function* () {
  const [baseArg, headArg] = range.includes("..") ? range.split(/\.\.\.?/) : [range, "HEAD"];
  const head = (yield* atlas.git("rev-parse", "--verify", `${headArg || "HEAD"}^{commit}`)).trim();
  const base = (yield* (range.includes("...") ? atlas.git("merge-base", baseArg || "HEAD", head) : atlas.git("rev-parse", "--verify", `${baseArg || "HEAD"}^{commit}`))).trim();
  const tmp = yield* makeTempDirectory("atlas-diff-");
  const B = yield* snapshot(atlas, base, path.join(tmp, "base")), H = yield* snapshot(atlas, head, path.join(tmp, "head"));
  return yield* compare(atlas, B, H, { base, head, id: id ?? `${base.slice(0, 7)}-${head.slice(0, 7)}` });
}));

const snapshot = (atlas: Atlas, rev: string, dir: string) => Effect.gen(function* () {
  const repo = path.join(dir, "repo"), factsDir = path.join(dir, "facts");
  yield* exec("git", ["clone", "-q", "--shared", "--no-checkout", atlas.target, repo]);
  yield* exec("git", ["-C", repo, "checkout", "-q", "--detach", rev]);
  yield* makeDirectory(factsDir);
  const a: Atlas = { ...atlas, target: repo, git: gitIn(repo), facts: (...p: string[]) => path.join(factsDir, ...p), build: (...p: string[]) => path.join(dir, "build", ...p) };
  const { files } = yield* analyzeGraph(a);
  yield* writeOwners(a, files);
  const facts = yield* loadFacts(a);
  return { a, rev, ...facts, rules: ruleFacts(facts) };
});

const compare = (atlas: Atlas, B: Snapshot, H: Snapshot, { base, head, id }: { base: string; head: string; id: string }) => Effect.gen(function* () {
  const files: ChangedFile[] = [];
  for (const line of (yield* atlas.git("diff", "--numstat", "-M", base, head)).split("\n").filter(Boolean)) {
    const [add, del, ...rest] = line.split("\t");
    const p = rest.join("\t");
    const m = p.match(/^(.*)\{(.*) => (.*)\}(.*)$/) ?? p.match(/^()(.*) => (.*)()$/);
    const from = m ? (m[1] + m[2] + m[4]).replace(/\/\//g, "/") : p, to = m ? (m[1] + m[3] + m[4]).replace(/\/\//g, "/") : p;
    files.push({ path: to, from: from !== to ? from : undefined, added: +add || 0, removed: +del || 0, binary: add === "-", hunks: [] });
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
  const touched = new Set<string>();
  for (const [k, d] of Object.entries(H.graph.decls)) {
    const f = byPath.get(d.file);
    if (!f) continue;
    const was = B.graph.decls[`${oldPath(f)}#${d.name}`];
    const change = !was ? "added" : f.hunks.some((h) => touches(d.start, d.end, h.new)) ? "edited" : null;
    if (change) { decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change, start: d.start, end: d.end }); touched.add(k); }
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
  for (const f of files) { const c = H.files[f.path] ? H.owner[f.path] : B.owner[oldPath(f)]; if (c) compOfFile.set(f, c); }
  const comps = new Map<string, CompChange>();
  for (const [f, c] of compOfFile) {
    const x = comps.get(c) ?? { id: c, files: 0, added: 0, removed: 0, change: "edited" };
    x.files++; x.added += f.added; x.removed += f.removed;
    comps.set(c, x);
  }
  const headComps = new Set(Object.values(H.owner)), baseComps = new Set(Object.values(B.owner));
  for (const c of comps.values()) c.change = !baseComps.has(c.id) ? "added" : !headComps.has(c.id) ? "removed" : "edited";
  const neighbors = new Set<string>();
  for (const { from: a, to: b } of eH.values()) { if (comps.has(a) && !comps.has(b)) neighbors.add(b); if (comps.has(b) && !comps.has(a)) neighbors.add(a); }

  const users = new Map<string, Set<string>>();
  const link = (to: string, from: string) => { if (!users.has(to)) users.set(to, new Set()); users.get(to)!.add(from); };
  for (const e of depEdges(H)) if (follows(e.kind, false)) link(e.to.id, e.from.id);
  for (const decl of Object.keys(H.graph.decls)) link(decl, decl.split("#")[0]);
  const seeds = [...touched, ...files.filter((f) => H.files[f.path]).map((f) => f.path)];
  const seen = new Set(seeds), queue = [...seeds];
  while (queue.length) for (const u of users.get(queue.shift()!) ?? []) if (!seen.has(u)) { seen.add(u); queue.push(u); }
  const reachedFiles = [...new Set([...seen].map((x) => x.split("#")[0]))].filter((f) => H.files[f] && !H.files[f].test);
  const entries = H.entries.length
    ? H.entries.filter((e) => reachedFiles.includes(e.file) || seen.has(e.unit)).map((e) => ({ kind: e.kind, label: e.label, file: e.file, line: e.line }))
    : reachedFiles.filter((f) => !H.files[f].inbound).map((f) => ({ kind: "file", label: f, file: f, line: 1 }));
  const blastComps: Record<string, number> = {};
  for (const f of reachedFiles) { const c = H.owner[f]; if (c && !byPath.has(f)) blastComps[c] = (blastComps[c] ?? 0) + 1; }

  const compCycles = (S: Snapshot) => cycles(lift(importGraph(S.files, S.fileEdges, { types: false }), (f) => S.owner[f]));
  const baseCycles = new Set(compCycles(B).map((c) => c.join(",")));
  const newCycles = compCycles(H).filter((c) => !baseCycles.has(c.join(",")));

  let rulesBroken: Change["risks"]["rulesBroken"] = null;
  const rulesFile = atlas.content("rules.md");
  if (yield* exists(rulesFile)) {
    const text = yield* readText(rulesFile);
    const keys = (S: Snapshot) => new Map(runRules(S.rules, S.rev, parseRules(text)).rules.flatMap((r) => r.violations.map((v) => [`${r.id}\t${violationLabel(v)}`, { rule: r.id, statement: r.statement, ...v }])));
    const kb = keys(B);
    rulesBroken = [...keys(H)].filter(([k]) => !kb.has(k)).map(([, v]) => ({ rule: v.rule, statement: v.statement, what: violationLabel(v), evidence: v.evidence.slice(0, 3) }));
  }

  let divergences: Change["risks"]["divergences"] = null;
  const model = yield* readJSON(atlas.build("likec4-model.json"), null);
  if (model) {
    const rows = (S: Snapshot) => { const r = reflexion(atlas.config, model, { ...S, head: S.rev }); return new Map(Object.values(r.levels).flat().filter((x) => x.class === "divergence" && !x.weak).map((x) => [`${x.level}\t${x.from}\t${x.to}`, x])); };
    const rb = rows(B);
    divergences = [...rows(H)].filter(([k]) => !rb.has(k)).map(([, x]) => ({ level: x.level, from: x.from, to: x.to, evidence: x.items.slice(0, 3).map((i) => ({ file: i.file, line: i.line, detail: i.detail })) }));
  }

  const { coupling } = yield* gitSignals(H.a.git, H.files, H.fileEdges, atlas.config.gitMonths);
  const changed = new Set(files.map((f) => f.path));
  const missingPartners: Types.Mutable<Change["risks"]["missingPartners"]> = [];
  for (const c of coupling) {
    if (c.degree < COUPLING_MIN) continue;
    for (const [a, b] of [[c.entity, c.coupled], [c.coupled, c.entity]]) if (changed.has(a) && !changed.has(b) && H.files[b] !== undefined) missingPartners.push({ changed: a, partner: b, degree: c.degree, shared: c.shared, imports: c.imports });
  }

  let claims: Change["risks"]["staleClaims"] = null;
  const all = yield* loadClaims(atlas);
  if (all[0]?.head === base) {
    const oldHunks = new Map(files.map((f) => [oldPath(f), f.hunks.map((h) => h.old)]));
    claims = all.filter((c) => c.evidence.some((e) => "path" in e && oldHunks.get(e.path)?.some((h) => touches(e.start, e.end, h)))).map((c) => ({ id: c.id, page: c.page, claim: c.claim.slice(0, 200) }));
  }

  const order = layerOrder([...comps.keys()], lift(importGraph(H.files, H.fileEdges, { types: true }), (f) => H.owner[f]), (c) => [comps.get(c)!.files ? 0 : 1, c]);
  const filesByComp = order.map((c) => ({ component: c, files: files.filter((f) => compOfFile.get(f) === c).map((f) => f.path) }));
  const other = files.filter((f) => !compOfFile.has(f)).map((f) => f.path);
  if (other.length) filesByComp.push({ component: "(no component)", files: other });

  const result: Change = {
    id, base, head, subject: (yield* atlas.git("log", "-1", "--format=%s", head)).trim(), date: (yield* atlas.git("log", "-1", "--format=%cI", head)).trim(), commits: +(yield* atlas.git("rev-list", "--count", `${base}..${head}`)).trim(),
    files, decls, components: [...comps.values()], neighbors: [...neighbors].sort(), edgesAdded, edgesRemoved,
    context: [...eH].filter(([k, e]) => eB.has(k) && (comps.has(e.from) || comps.has(e.to))).map(([, e]) => ({ from: e.from, to: e.to, ...edgeEv(e.edges) })),
    blast: { files: reachedFiles.filter((f) => !byPath.has(f)).length, components: blastComps, entries: entries.slice(0, LIMIT) },
    risks: { newCycles, rulesBroken, divergences, missingPartners: missingPartners.sort((a, b) => b.degree - a.degree).slice(0, LIMIT), staleClaims: claims },
    review: filesByComp,
  };
  yield* writeJSON(atlas.facts("changes", `${id}.json`), result);
  return result;
});

export const lineTotals = (r: Change) => ({ plus: r.files.reduce((a, f) => a + f.added, 0), minus: r.files.reduce((a, f) => a + f.removed, 0) });

export function diffText(r: Change) {
  const L: string[] = [];
  const { plus, minus } = lineTotals(r);
  L.push(`diff ${r.base.slice(0, 8)}..${r.head.slice(0, 8)}: ${plural(r.commits, "commit")}, ${plural(r.files.length, "file")} (+${plus} −${minus}), ${plural(r.decls.length, "declaration")} changed, ${plural(r.components.length, "component")} touched`);
  for (const c of r.components) L.push(`  ${c.change.padEnd(7)} ${c.id}  ${plural(c.files, "file")} +${c.added} −${c.removed}`);
  for (const e of r.edgesAdded) L.push(`  new dependency ${e.from} -> ${e.to}  (${e.file}:${e.line})`);
  for (const e of r.edgesRemoved) L.push(`  removed dependency ${e.from} -> ${e.to}`);
  L.push(`blast: ${plural(r.blast.files, "other file")} reach the change, in ${plural(Object.keys(r.blast.components).length, "component")}; ${plural(r.blast.entries.length, "entry point")}${r.blast.entries.length ? ": " + r.blast.entries.slice(0, 6).map((e) => e.label).join(", ") : ""}`);
  const k = r.risks;
  for (const c of k.newCycles) L.push(`risk: new cycle ${c.join(" <-> ")}`);
  for (const v of k.rulesBroken ?? []) L.push(`risk: rule ${v.rule} newly broken: ${v.what}`);
  for (const d of k.divergences ?? []) L.push(`risk: new divergence (${d.level}) ${d.from} -> ${d.to}`);
  for (const m of k.missingPartners.slice(0, 10)) L.push(`risk: ${m.changed} changed without ${m.partner} (together in ${m.degree}% of their commits${m.imports ? "" : ", no import between them"})`);
  if (k.staleClaims?.length) L.push(`atlas: ${plural(k.staleClaims.length, "claim")} cite lines this change edits`);
  return L.join("\n");
}
