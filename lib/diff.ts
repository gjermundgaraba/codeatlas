// `atlas diff <base>..<head>`: what a code change does to the architecture, computed with no agent.
//
// Both revisions are analysed from scratch in shared clones under a temp dir (the target checkout is never
// touched), so it works on a fresh atlas: `atlas init` is enough. It writes facts/changes/<id>.json; `atlas
// diff` also writes build/changes/<id>.html, one self-contained page, and `atlas build` adds the page to the site.
//
//   files       changed files with +/- line counts and their hunks
//   decls       declarations added, removed or edited (a hunk overlaps their lines)
//   components  the model components (atlas.json model rules, the same mapping as model-map.json) the change
//               touches, with the import edges between components that it adds or removes
//   blast       everything at head that reaches a changed declaration or file, and the roots it reaches from
//               (entry points for Effect code, otherwise files nothing imports)
//   risks       new import cycles between components, architecture rules (content/rules.md) newly broken,
//               new reflexion divergences (when the model is exported), changed files whose usual co-change
//               partners did not change, and atlas claims whose cited lines the change edits
import path from "node:path";
import * as Effect from "effect/Effect";
import { loadFacts, exec, exists, gitIn, makeDirectory, makeTempDirectory, readJSON, readJSONL, readText, writeJSON, type Atlas } from "./io.ts";
import type { Claim } from "./content.ts";
import { analyzeGraph, gitSignals } from "./analyze/graph.ts";
import { componentKey, containerId, fileOwners } from "./analyze/model.ts";
import { layerOrder, scc } from "./query-core.ts";
import { ruleFacts, runRules, type EvidenceRow } from "./rules.ts";
import type { FileEdge, Files } from "./facts.ts";
import { loadGenerated, reflexion } from "./reflexion.ts";

export const COUPLING_MIN = 50;
const LIMIT = 40;

type Snapshot = Effect.Success<ReturnType<typeof snapshot>>;
type Range = [number, number];
interface ChangedFile { path: string; from: string | undefined; added: number; removed: number; binary: boolean; hunks: { old: Range; new: Range }[] }
interface CompChange { id: string; files: number; added: number; removed: number; change: string }
export type Change = Effect.Success<ReturnType<typeof compare>>;

export const diff = (atlas: Atlas, range: string, { id }: { id?: string } = {}) => Effect.scoped(Effect.gen(function* () {
  const [baseArg, headArg] = range.includes("..") ? range.split(/\.\.\.?/) : [range, "HEAD"];
  const base = (yield* atlas.git("rev-parse", "--verify", `${baseArg || "HEAD"}^{commit}`)).trim();
  const head = (yield* atlas.git("rev-parse", "--verify", `${headArg || "HEAD"}^{commit}`)).trim();
  const tmp = yield* makeTempDirectory("atlas-diff-");
  const B = yield* snapshot(atlas, base, path.join(tmp, "base")), H = yield* snapshot(atlas, head, path.join(tmp, "head"));
  return yield* compare(atlas, B, H, { base, head, id: id ?? `${base.slice(0, 7)}-${head.slice(0, 7)}` });
}));

/** Facts for one revision: a shared clone checked out at rev, analysed into its own facts dir. */
const snapshot = (atlas: Atlas, rev: string, dir: string) => Effect.gen(function* () {
  const repo = path.join(dir, "repo"), factsDir = path.join(dir, "facts");
  yield* exec("git", ["clone", "-q", "--shared", "--no-checkout", atlas.target, repo]);
  yield* exec("git", ["-C", repo, "checkout", "-q", "--detach", rev]);
  yield* makeDirectory(factsDir);
  const a: Atlas = { ...atlas, target: repo, git: gitIn(repo), facts: (...p: string[]) => path.join(factsDir, ...p), build: (...p: string[]) => path.join(dir, "build", ...p) };
  yield* analyzeGraph(a);
  const files: Files = yield* readJSON(a.facts("files.json"));
  const owner = fileOwners(atlas.config.model ?? {}, files).owner;
  for (const [f, r] of Object.entries(files)) owner[f] ??= componentKey(containerId(r.package), r.module);
  yield* writeJSON(a.facts("model-map.json"), owner);
  const facts = yield* loadFacts(a);
  return { a, rev, ...facts, rules: ruleFacts(facts) };
});

const compare = (atlas: Atlas, B: Snapshot, H: Snapshot, { base, head, id }: { base: string; head: string; id: string }) => Effect.gen(function* () {
  // --- Files and hunks ------------------------------------------------------------------------------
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
    if (line.startsWith("+++ /dev/null")) { cur = undefined; continue; }
    const d = line.match(/^diff --git a\/(.*) b\/(.*)$/);
    if (d) { cur = byPath.get(d[2]); continue; }
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (h && cur) cur.hunks.push({ old: [+h[1], +h[1] + (h[2] == null ? 1 : +h[2]) - 1], new: [+h[3], +h[3] + (h[4] == null ? 1 : +h[4]) - 1] });
  }
  const oldPath = (f: ChangedFile) => f.from ?? f.path;
  const touches = (a: number, b: number, [x, y]: Range) => (y >= x ? a <= y && b >= x : x >= a && x <= b);

  // --- Declarations -----------------------------------------------------------------------------------
  const decls: { id: string; file: string; name: string; kind: string; change: string; start: number; end: number; at?: string; headFile?: string }[] = [];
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
    if (byPath.has(now) && !H.graph.decls[`${now}#${d.name}`]) decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change: "removed", start: d.start, end: d.end, at: "base", headFile: now });
  }

  // --- Components and the edges between them -------------------------------------------------------
  const compEdges = (S: Snapshot) => {
    const m = new Map<string, { from: string; to: string; edges: FileEdge[] }>();
    for (const e of S.fileEdges) {
      if (S.files[e.from]?.test) continue;
      const a = S.owner[e.from], b = S.owner[e.to];
      if (a === b) continue;
      const k = `${a} -> ${b}`;
      (m.get(k) ?? m.set(k, { from: a, to: b, edges: [] }).get(k)!).edges.push(e);
    }
    return m;
  };
  type CompEdges = ReturnType<typeof compEdges>;
  const eB = compEdges(B), eH = compEdges(H);
  const importLine = (S: Snapshot, from: string, to: string) => S.files[from]?.imports.find((i) => i.file === to)?.line ?? 1;
  const edgeEv = (S: Snapshot, list: FileEdge[]) => { const e = list[0]; return { file: e.from, line: importLine(S, e.from, e.to), detail: `${e.from} imports ${(e.names ?? []).slice(0, 3).join(", ") || "*"} from ${e.to}`, count: list.length }; };
  const graph = (m: CompEdges) => { const g: Record<string, string[]> = {}; for (const e of m.values()) (g[e.from] ??= []).push(e.to); return g; };
  const edgesAdded = [...eH].filter(([k]) => !eB.has(k)).map(([, e]) => ({ from: e.from, to: e.to, at: "head", ...edgeEv(H, e.edges) }));
  const edgesRemoved = [...eB].filter(([k]) => !eH.has(k)).map(([, e]) => ({ from: e.from, to: e.to, at: "base", ...edgeEv(B, e.edges) }));
  const compOfFile = new Map<ChangedFile, string>();
  for (const f of files) if (H.files[f.path] || B.files[oldPath(f)]) compOfFile.set(f, H.files[f.path] ? H.owner[f.path] : B.owner[oldPath(f)]);
  const comps = new Map<string, CompChange>();
  for (const [f, c] of compOfFile) {
    const x = comps.get(c) ?? { id: c, files: 0, added: 0, removed: 0, change: "edited" };
    x.files++; x.added += f.added; x.removed += f.removed;
    comps.set(c, x);
  }
  const headComps = new Set(Object.values(H.owner)), baseComps = new Set(Object.values(B.owner));
  for (const c of comps.values()) c.change = !baseComps.has(c.id) ? "added" : !headComps.has(c.id) ? "removed" : "edited";
  // One hop of context: unchanged components on the other end of an edge into or out of a changed one.
  const neighbors = new Set<string>();
  for (const { from: a, to: b } of eH.values()) { if (comps.has(a) && !comps.has(b)) neighbors.add(b); if (comps.has(b) && !comps.has(a)) neighbors.add(a); }

  // --- Blast radius at head -----------------------------------------------------------------------
  const users = new Map<string, Set<string>>();
  const link = (to: string, from: string) => { if (!users.has(to)) users.set(to, new Set()); users.get(to)!.add(from); };
  for (const r of H.graph.refs) if (r.kind !== "type") link(r.to, r.from);
  for (const e of H.fileEdges) if (!e.typeOnly) link(e.to, e.from);
  for (const decl of Object.keys(H.graph.decls)) link(decl, decl.split("#")[0]);
  const seeds = [...touched, ...files.filter((f) => H.files[f.path]).map((f) => f.path)];
  const seen = new Set(seeds), queue = [...seeds];
  while (queue.length) for (const u of users.get(queue.shift()!) ?? []) if (!seen.has(u)) { seen.add(u); queue.push(u); }
  const reachedFiles = [...new Set([...seen].map((x) => x.split("#")[0]))].filter((f) => H.files[f] && !H.files[f].test);
  const entries = H.units?.entries?.length
    ? H.units.entries.filter((e) => reachedFiles.includes(e.file) || seen.has(e.unit)).map((e) => ({ kind: e.kind, label: e.label, file: e.file, line: e.line }))
    : reachedFiles.filter((f) => !H.files[f].inbound).map((f) => ({ kind: "file", label: f, file: f, line: 1 }));
  const blastComps: Record<string, number> = {};
  for (const f of reachedFiles) if (!byPath.has(f)) blastComps[H.owner[f]] = (blastComps[H.owner[f]] ?? 0) + 1;

  // --- Risks ----------------------------------------------------------------------------------------
  const cycles = (m: CompEdges) => scc(graph(m)).filter((c) => c.length > 1);
  const baseCycles = new Set(cycles(eB).map((c) => c.join(",")));
  const newCycles = cycles(eH).filter((c) => !baseCycles.has(c.join(",")));

  let rulesBroken: { rule: string; statement: string; what: string; evidence: EvidenceRow[] }[] | null = null;
  const rulesFile = atlas.content("rules.md");
  if (yield* exists(rulesFile)) {
    const text = yield* readText(rulesFile);
    const keys = (S: Snapshot) => new Map(runRules(S.rules, S.rev, text).rules.flatMap((r) => r.violations.map((v) => [`${r.id}\t${v.cycle ? v.cycle.join(" -> ") : `${v.from} -> ${v.to}`}`, { rule: r.id, statement: r.statement, ...v }])));
    const kb = keys(B);
    rulesBroken = [...keys(H)].filter(([k]) => !kb.has(k)).map(([, v]) => ({ rule: v.rule, statement: v.statement, what: v.cycle ? `cycle ${v.cycle.join(" -> ")}` : `${v.from} -> ${v.to}`, evidence: v.evidence.slice(0, 3) }));
  }

  let divergences: { level: string; from: string; to: string; evidence: { file: string; line: number; detail: string }[] }[] | null = null;
  const model = yield* readJSON(atlas.build("likec4-model.json"), null);
  if (model) {
    const generated = yield* loadGenerated(atlas);
    const rows = (S: Snapshot) => { const r = reflexion(atlas.config, model, { ...S, head: S.rev, generated }); return new Map([...r.levels.container!, ...r.levels.component!].filter((x) => x.class === "divergence" && !x.weak).map((x) => [`${x.level}\t${x.from}\t${x.to}`, x])); };
    const rb = rows(B);
    divergences = [...rows(H)].filter(([k]) => !rb.has(k)).map(([, x]) => ({ level: x.level, from: x.from, to: x.to, evidence: x.items.slice(0, 3).map((i) => ({ file: i.file, line: i.line, detail: i.detail })) }));
  }

  // Co-change: history up to head. Use the atlas's coupling facts when they are at head, else compute them.
  const atHead = (yield* exists(atlas.facts("coupling.json"))) && (yield* readText(atlas.facts("head.txt")).pipe(Effect.orElseSucceed(() => ""))).trim() === head;
  let coupling: { entity: string; coupled: string; degree: number; shared: number; imports?: boolean }[];
  if (atHead) coupling = yield* readJSON(atlas.facts("coupling.json"));
  else {
    const py = yield* gitSignals(atlas.config, H.a.target, H.a.facts());
    coupling = py.code === 0 ? yield* readJSON(H.a.facts("coupling.json"), []) : [];
  }
  const changed = new Set(files.map((f) => f.path));
  const missingPartners: { changed: string; partner: string; degree: number; shared: number; imports: boolean }[] = [];
  for (const c of coupling) {
    if (c.degree < COUPLING_MIN) continue;
    for (const [a, b] of [[c.entity, c.coupled], [c.coupled, c.entity]]) if (changed.has(a) && !changed.has(b) && H.files[b] !== undefined) missingPartners.push({ changed: a, partner: b, degree: c.degree, shared: c.shared, imports: !!c.imports });
  }

  // Atlas claims whose cited lines this change edits (needs a checked atlas at base).
  let claims: { id: string; page: string; claim: string }[] | null = null;
  const all: Claim[] = yield* readJSONL(atlas.build("claims.jsonl"));
  if (all.length && all[0].head === base) {
    const oldHunks = new Map(files.map((f) => [oldPath(f), f.hunks.map((h) => h.old)]));
    claims = all.filter((c) => c.evidence.some((e) => "start" in e && oldHunks.get(e.path)?.some((h) => touches(e.start, e.end, h)))).map((c) => ({ id: c.id, page: c.page, claim: c.claim.slice(0, 200) }));
  }

  // --- Review order: components in dependency order, lowest layer first -------------------------------
  const order = layerOrder([...comps.keys()], graph(eH), (c) => [comps.get(c)!.files ? 0 : 1, c]);
  const filesByComp = order.map((c) => ({ component: c, files: files.filter((f) => compOfFile.get(f) === c).map((f) => f.path) }));
  const other = files.filter((f) => !compOfFile.has(f)).map((f) => f.path);
  if (other.length) filesByComp.push({ component: "(not code)", files: other });

  const result = {
    id, base, head, subject: (yield* atlas.git("log", "-1", "--format=%s", head)).trim(), date: (yield* atlas.git("log", "-1", "--format=%cI", head)).trim(), commits: +(yield* atlas.git("rev-list", "--count", `${base}..${head}`)).trim(),
    files, decls, components: [...comps.values()], neighbors: [...neighbors].sort(), edgesAdded, edgesRemoved,
    context: [...eH].filter(([k, e]) => eB.has(k) && (comps.has(e.from) || comps.has(e.to))).map(([, e]) => ({ from: e.from, to: e.to, ...edgeEv(H, e.edges) })),
    blast: { files: reachedFiles.filter((f) => !byPath.has(f)).length, components: blastComps, entries: entries.slice(0, LIMIT) },
    risks: { newCycles, rulesBroken, divergences, missingPartners: missingPartners.sort((a, b) => b.degree - a.degree).slice(0, LIMIT), staleClaims: claims },
    review: filesByComp,
  };
  yield* writeJSON(atlas.facts("changes", `${id}.json`), result);
  return result;
});

export const n = (x: number, w: string) => `${x} ${w}${x === 1 ? "" : "s"}`;
export const lineTotals = (r: Change) => ({ plus: r.files.reduce((a, f) => a + f.added, 0), minus: r.files.reduce((a, f) => a + f.removed, 0) });

export function diffText(r: Change) {
  const L: string[] = [];
  const { plus, minus } = lineTotals(r);
  L.push(`diff ${r.base.slice(0, 8)}..${r.head.slice(0, 8)}: ${n(r.commits, "commit")}, ${n(r.files.length, "file")} (+${plus} −${minus}), ${n(r.decls.length, "declaration")} changed, ${n(r.components.length, "component")} touched`);
  for (const c of r.components) L.push(`  ${c.change.padEnd(7)} ${c.id}  ${n(c.files, "file")} +${c.added} −${c.removed}`);
  for (const e of r.edgesAdded) L.push(`  new dependency ${e.from} -> ${e.to}  (${e.file}:${e.line})`);
  for (const e of r.edgesRemoved) L.push(`  removed dependency ${e.from} -> ${e.to}`);
  L.push(`blast: ${n(r.blast.files, "other file")} reach the change, in ${n(Object.keys(r.blast.components).length, "component")}; ${n(r.blast.entries.length, "entry point")}${r.blast.entries.length ? ": " + r.blast.entries.slice(0, 6).map((e) => e.label).join(", ") : ""}`);
  const k = r.risks;
  for (const c of k.newCycles) L.push(`risk: new cycle ${c.join(" <-> ")}`);
  for (const v of k.rulesBroken ?? []) L.push(`risk: rule ${v.rule} newly broken: ${v.what}`);
  for (const d of k.divergences ?? []) L.push(`risk: new divergence (${d.level}) ${d.from} -> ${d.to}`);
  for (const m of k.missingPartners.slice(0, 10)) L.push(`risk: ${m.changed} changed without ${m.partner} (together in ${m.degree}% of their commits${m.imports ? "" : ", no import between them"})`);
  if (k.staleClaims?.length) L.push(`atlas: ${n(k.staleClaims.length, "claim")} cite lines this change edits`);
  return L.join("\n");
}
