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
import { exec, exists, gitIn, listFiles, makeDirectory, makeTempDirectory, readJSON, readJSONL, readText, run, writeJSON, type Atlas } from "./io.ts";
import { ROOT } from "./util.ts";
import type { Claim } from "./check.ts";
import type { FileEdge, Files, Graph, Units } from "./facts.ts";
import { analyzeGraph } from "./analyze/graph.ts";
import { fileOwners, ident } from "./analyze/model.ts";
import { layerOrder, scc } from "./query-core.ts";
import { loadRuleFacts, runRules, type EvidenceRow } from "./rules.ts";
import { reflexion } from "./reflexion.ts";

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
  const repo = path.join(dir, "repo"), facts = path.join(dir, "facts");
  yield* exec("git", ["clone", "-q", "--shared", "--no-checkout", atlas.target, repo]);
  yield* exec("git", ["-C", repo, "checkout", "-q", "--detach", rev]);
  yield* makeDirectory(facts);
  const a: Atlas = { ...atlas, target: repo, git: gitIn(repo), facts: (...p: string[]) => path.join(facts, ...p), build: (...p: string[]) => path.join(dir, "build", ...p) };
  yield* analyzeGraph(a);
  const files: Files = yield* readJSON(a.facts("files.json"));
  const owner = fileOwners(atlas.config.model ?? {}, files).owner;
  // Code outside every configured container (often a package the change adds) gets a component named after
  // its package and module, the way \`atlas analyze\` names default containers.
  for (const [f, r] of Object.entries(files)) owner[f] ??= `${ident(r.package === "." ? "root" : r.package.split("/").pop()!)}.${ident(r.module.split("/").pop()!) || "root"}`;
  yield* writeJSON(a.facts("model-map.json"), owner);
  const graph: Graph = yield* readJSON(a.facts("graph.json")), edges: FileEdge[] = yield* readJSON(a.facts("edges.json")), units: Units | null = yield* readJSON(a.facts("units.json"), null);
  return { a, rev, files, owner, graph, edges, units, rules: yield* loadRuleFacts(a) };
});

const compare = (atlas: Atlas, B: Snapshot, H: Snapshot, { base, head, id }: { base: string; head: string; id: string }) => Effect.gen(function* () {
  const git = (...args: string[]) => atlas.git(...args);
  // --- Files and hunks ------------------------------------------------------------------------------
  const files: ChangedFile[] = [];
  for (const line of (yield* git("diff", "--numstat", "-M", base, head)).split("\n").filter(Boolean)) {
    const [add, del, ...rest] = line.split("\t");
    const p = rest.join("\t");
    const m = p.match(/^(.*)\{(.*) => (.*)\}(.*)$/) ?? p.match(/^()(.*) => (.*)()$/);
    const from = m ? (m[1] + m[2] + m[4]).replace(/\/\//g, "/") : p, to = m ? (m[1] + m[3] + m[4]).replace(/\/\//g, "/") : p;
    files.push({ path: to, from: from !== to ? from : undefined, added: +add || 0, removed: +del || 0, binary: add === "-", hunks: [] });
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  let cur: ChangedFile | undefined;
  for (const line of (yield* git("diff", "-U0", "-M", "--no-color", base, head)).split("\n")) {
    const f = line.match(/^\+\+\+ b\/(.*)$/);
    if (f) { cur = byPath.get(f[1]); continue; }
    if (line.startsWith("+++ /dev/null")) { cur = undefined; continue; }
    const d = line.match(/^diff --git a\/(.*) b\/(.*)$/);
    if (d) { cur = byPath.get(d[2]); continue; }
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (h && cur) cur.hunks.push({ old: [+h[1], +h[1] + (h[2] == null ? 1 : +h[2]) - 1], new: [+h[3], +h[3] + (h[4] == null ? 1 : +h[4]) - 1] });
  }
  const oldPath = (f: ChangedFile) => f.from ?? f.path;
  const overlaps = (a: number, b: number, [x, y]: Range) => y >= x && a <= y && b >= x;

  // --- Declarations -----------------------------------------------------------------------------------
  const decls: { id: string; file: string; name: string; kind: string; change: string; start: number; end: number; at?: string }[] = [];
  const touched = new Set<string>();
  for (const [k, d] of Object.entries(H.graph.decls)) {
    const f = byPath.get(d.file);
    if (!f) continue;
    const was = B.graph.decls[`${oldPath(f)}#${d.name}`];
    if (!was) { decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change: "added", start: d.start, end: d.end }); touched.add(k); }
    else if (f.hunks.some((h) => overlaps(d.start, d.end, h.new) || (h.new[1] < h.new[0] && h.new[0] >= d.start && h.new[0] <= d.end))) { decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change: "edited", start: d.start, end: d.end }); touched.add(k); }
  }
  const renamedFrom = new Map(files.filter((f) => f.from).map((f) => [f.from!, f.path]));
  for (const [k, d] of Object.entries(B.graph.decls)) {
    const now = renamedFrom.get(d.file) ?? d.file;
    if (byPath.has(now) && !H.graph.decls[`${now}#${d.name}`]) decls.push({ id: k, file: d.file, name: d.name, kind: d.kind, change: "removed", start: d.start, end: d.end, at: "base" });
  }

  // --- Components and the edges between them -------------------------------------------------------
  const compEdges = (S: Snapshot) => {
    const m = new Map<string, FileEdge[]>();
    for (const e of S.edges) {
      if (S.files[e.from]?.test) continue;
      const a = S.owner[e.from], b = S.owner[e.to];
      if (!a || !b || a === b) continue;
      const k = `${a} -> ${b}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(e);
    }
    return m;
  };
  const eB = compEdges(B), eH = compEdges(H);
  const importLine = (S: Snapshot, from: string, to: string) => S.files[from]?.imports.find((i) => i.file === to)?.line ?? 1;
  const edgeEv = (S: Snapshot, list: FileEdge[]) => { const e = list[0]; return { file: e.from, line: importLine(S, e.from, e.to), detail: `${e.from} imports ${(e.names ?? []).slice(0, 3).join(", ") || "*"} from ${e.to}`, count: list.length }; };
  const edgesAdded = [...eH].filter(([k]) => !eB.has(k)).map(([k, l]) => ({ from: k.split(" -> ")[0], to: k.split(" -> ")[1], at: "head", ...edgeEv(H, l) }));
  const edgesRemoved = [...eB].filter(([k]) => !eH.has(k)).map(([k, l]) => ({ from: k.split(" -> ")[0], to: k.split(" -> ")[1], at: "base", ...edgeEv(B, l) }));
  const compOf = (f: string, S: Snapshot) => S.owner[f] ?? "(unmapped)";
  const comps = new Map<string, CompChange>();
  for (const f of files) {
    const inHead = !!H.files[f.path], inBase = !!B.files[oldPath(f)];
    if (!inHead && !inBase) continue;
    const c = inHead ? compOf(f.path, H) : compOf(oldPath(f), B);
    const x = comps.get(c) ?? { id: c, files: 0, added: 0, removed: 0, change: "edited" };
    x.files++; x.added += f.added; x.removed += f.removed;
    comps.set(c, x);
  }
  const headComps = new Set(Object.values(H.owner)), baseComps = new Set(Object.values(B.owner));
  for (const c of comps.values()) c.change = !baseComps.has(c.id) ? "added" : !headComps.has(c.id) ? "removed" : "edited";
  // One hop of context: unchanged components on the other end of an edge into or out of a changed one.
  const neighbors = new Set<string>();
  for (const [k] of eH) { const [a, b] = k.split(" -> "); if (comps.has(a) && !comps.has(b)) neighbors.add(b); if (comps.has(b) && !comps.has(a)) neighbors.add(a); }

  // --- Blast radius at head -----------------------------------------------------------------------
  const users = new Map<string, Set<string>>();
  const link = (to: string, from: string) => { if (!users.has(to)) users.set(to, new Set()); users.get(to)!.add(from); };
  for (const r of H.graph.refs) if (r.kind !== "type") link(r.to, r.from);
  for (const e of H.edges) if (!e.typeOnly) link(e.to, e.from);
  for (const decl of Object.keys(H.graph.decls)) link(decl, decl.split("#")[0]);
  const seeds = [...touched, ...files.filter((f) => H.files[f.path]).map((f) => f.path)];
  const seen = new Set(seeds), queue = [...seeds];
  while (queue.length) for (const u of users.get(queue.shift()!) ?? []) if (!seen.has(u)) { seen.add(u); queue.push(u); }
  const reachedFiles = [...new Set([...seen].map((x) => x.split("#")[0]))].filter((f) => H.files[f] && !H.files[f].test);
  const entries = H.units?.entries?.length
    ? H.units.entries.filter((e) => reachedFiles.includes(e.file) || seen.has(e.unit)).map((e) => ({ kind: e.kind, label: e.label, file: e.file, line: e.line }))
    : reachedFiles.filter((f) => !H.files[f].inbound).map((f) => ({ kind: "file", label: f, file: f, line: 1 }));
  const blastComps: Record<string, number> = {};
  for (const f of reachedFiles) if (!byPath.has(f)) { const c = compOf(f, H); blastComps[c] = (blastComps[c] ?? 0) + 1; }

  // --- Risks ----------------------------------------------------------------------------------------
  const cycles = (m: Map<string, unknown>) => scc([...m.keys()].reduce((acc: Record<string, string[]>, k) => { const [a, b] = k.split(" -> "); (acc[a] ??= []).push(b); return acc; }, {})).filter((c) => c.length > 1);
  const baseCycles = new Set(cycles(eB).map((c) => c.join(",")));
  const newCycles = cycles(eH).filter((c) => !baseCycles.has(c.join(",")));

  let rulesBroken: { rule: string; statement: string; what: string; evidence: EvidenceRow[] }[] | { error: string } | null = null;
  const rulesFile = atlas.content("rules.md");
  if (yield* exists(rulesFile)) {
    const text = yield* readText(rulesFile);
    const keys = (S: Snapshot) => new Map(runRules(S.rules, S.rev, text).rules.flatMap((r) => r.violations.map((v) => [`${r.id}\t${v.cycle ? v.cycle.join(" -> ") : `${v.from} -> ${v.to}`}`, { rule: r.id, statement: r.statement, ...v }])));
    try { const kb = keys(B); rulesBroken = [...keys(H)].filter(([k]) => !kb.has(k)).map(([, v]) => ({ rule: v.rule, statement: v.statement, what: v.cycle ? `cycle ${v.cycle.join(" -> ")}` : `${v.from} -> ${v.to}`, evidence: (v.evidence ?? []).slice(0, 3) })); } catch (e) { rulesBroken = { error: (e as Error).message }; }
  }

  let divergences: { level: string; from: string; to: string; evidence: { file: string; line: number; detail: string }[] }[] | { error: string } | null = null;
  const model = yield* readJSON(atlas.build("likec4-model.json"), null);
  if (model) {
    const generated = yield* Effect.forEach(yield* listFiles(atlas.content("model"), ".generated.c4"), readText);
    const rows = (S: Snapshot) => { const r = reflexion(atlas.config, model, { head: S.rev, files: S.files, owner: S.owner, graph: S.graph, units: S.units, generated }); return new Map([...r.levels.container!, ...r.levels.component!].filter((x) => x.class === "divergence" && !x.weak).map((x) => [`${x.level}\t${x.from}\t${x.to}`, x])); };
    try { const rb = rows(B); divergences = [...rows(H)].filter(([k]) => !rb.has(k)).map(([, x]) => ({ level: x.level, from: x.from, to: x.to, evidence: x.items.slice(0, 3).map((i) => ({ file: i.file, line: i.line, detail: i.detail })) })); } catch (e) { divergences = { error: (e as Error).message }; }
  }

  // Co-change: history up to head. Use the atlas's coupling facts when they are at head, else compute them.
  const atHead = (yield* exists(atlas.facts("coupling.json"))) && (yield* readText(atlas.facts("head.txt")).pipe(Effect.orElseSucceed(() => ""))).trim() === head;
  let coupling: { entity: string; coupled: string; degree: number; shared: number; imports?: boolean }[];
  if (atHead) coupling = yield* readJSON(atlas.facts("coupling.json"));
  else {
    const py = yield* run("python3", ["-I", path.join(ROOT, "lib/analyze/git_signals.py"), H.a.target, H.a.facts(), String(atlas.config.gitMonths ?? 12)]);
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
    claims = all.filter((c) => (c.evidence ?? []).some((e) => "start" in e && oldHunks.get(e.path)?.some((h) => overlaps(e.start, e.end, h) || (h[1] < h[0] && h[0] >= e.start && h[0] <= e.end)))).map((c) => ({ id: c.id, page: c.page, claim: c.claim.slice(0, 200) }));
  }

  // --- Review order: components in dependency order, lowest layer first -------------------------------
  const deps: Record<string, string[]> = {};
  for (const k of eH.keys()) { const [a, b] = k.split(" -> "); (deps[a] ??= []).push(b); }
  const order = layerOrder([...comps.keys()], deps, (c) => [comps.get(c)!.files ? 0 : 1, c]);
  const filesByComp = order.map((c) => ({ component: c, files: files.filter((f) => (H.files[f.path] ? compOf(f.path, H) : B.files[oldPath(f)] ? compOf(oldPath(f), B) : "(other)") === c).map((f) => f.path) }));
  const other = files.filter((f) => !H.files[f.path] && !B.files[oldPath(f)]).map((f) => f.path);
  if (other.length) filesByComp.push({ component: "(not code)", files: other });

  const result = {
    id, base, head, subject: (yield* git("log", "-1", "--format=%s", head)).trim(), date: (yield* git("log", "-1", "--format=%cI", head)).trim(), commits: +(yield* git("rev-list", "--count", `${base}..${head}`)).trim(),
    files, decls, components: [...comps.values()], neighbors: [...neighbors].sort(), edgesAdded, edgesRemoved,
    context: [...eH].filter(([k]) => eB.has(k) && k.split(" -> ").some((c) => comps.has(c))).map(([k, l]) => ({ from: k.split(" -> ")[0], to: k.split(" -> ")[1], ...edgeEv(H, l) })),
    blast: { files: reachedFiles.filter((f) => !byPath.has(f)).length, components: blastComps, entries: entries.slice(0, LIMIT) },
    risks: { newCycles, rulesBroken, divergences, missingPartners: missingPartners.sort((a, b) => b.degree - a.degree).slice(0, LIMIT), staleClaims: claims },
    review: filesByComp,
  };
  yield* writeJSON(atlas.facts("changes", `${id}.json`), result);
  return result;
});

export function diffText(r: Change) {
  const L: string[] = [];
  const n = (x: number, w: string) => `${x} ${w}${x === 1 ? "" : "s"}`;
  L.push(`diff ${r.base.slice(0, 8)}..${r.head.slice(0, 8)}: ${n(r.commits, "commit")}, ${n(r.files.length, "file")} (+${r.files.reduce((a, f) => a + f.added, 0)} −${r.files.reduce((a, f) => a + f.removed, 0)}), ${n(r.decls.length, "declaration")} changed, ${n(r.components.length, "component")} touched`);
  for (const c of r.components) L.push(`  ${c.change.padEnd(7)} ${c.id}  ${n(c.files, "file")} +${c.added} −${c.removed}`);
  for (const e of r.edgesAdded) L.push(`  new dependency ${e.from} -> ${e.to}  (${e.file}:${e.line})`);
  for (const e of r.edgesRemoved) L.push(`  removed dependency ${e.from} -> ${e.to}`);
  L.push(`blast: ${n(r.blast.files, "other file")} reach the change, in ${n(Object.keys(r.blast.components).length, "component")}; ${n(r.blast.entries.length, "entry point")}${r.blast.entries.length ? ": " + r.blast.entries.slice(0, 6).map((e) => e.label).join(", ") : ""}`);
  const k = r.risks;
  for (const c of k.newCycles) L.push(`risk: new cycle ${c.join(" <-> ")}`);
  for (const v of Array.isArray(k.rulesBroken) ? k.rulesBroken : []) L.push(`risk: rule ${v.rule} newly broken: ${v.what}`);
  for (const d of Array.isArray(k.divergences) ? k.divergences : []) L.push(`risk: new divergence (${d.level}) ${d.from} -> ${d.to}`);
  for (const m of k.missingPartners.slice(0, 10)) L.push(`risk: ${m.changed} changed without ${m.partner} (together in ${m.degree}% of their commits${m.imports ? "" : ", no import between them"})`);
  if (k.staleClaims?.length) L.push(`atlas: ${n(k.staleClaims.length, "claim")} cite lines this change edits`);
  return L.join("\n");
}
