// `atlas query`: answers structural questions from facts/ (graph.json, units.json, files.json, edges.json),
// for people and agents. Every answer carries file:line evidence.
//
//   path <from> <to> [--types]   shortest chain of references from one thing to another
//   who-provides <service>       layers that provide a service, and the composition chain up to an entry
//   uses <thing>                 direct users: references, `yield*`s, compositions
//   blast <thing> [--depth N]    everything that can reach <thing>, grouped by module
//   why <a> <b>                  every direct edge from a to b (files, modules or declarations)
//   cycles                       import cycles between files and between modules
//   entries                      entry points: main, routes, workers, processes
//   map --focus "<text>"         the repo map re-ranked toward files matching the text
//
// A <thing> is a declaration id (path#Name), a declaration name (SlackOutbox), a file path or suffix
// (slack/slack-outbox.ts), a module (apps/server/src/slack), or an external service (SqlClient).
import fs from "node:fs";
import path from "node:path";
import { readJSON } from "./util.mjs";

export function loadIndex(atlas) {
  const graph = readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] });
  const units = readJSON(atlas.facts("units.json"), null);
  const files = readJSON(atlas.facts("files.json"), {});
  const fileEdges = readJSON(atlas.facts("edges.json"), []);
  const nodes = new Map(); // id -> {id, label, file, line, kind}
  const out = new Map(), inn = new Map();
  const node = (id, n) => { if (!nodes.has(id)) nodes.set(id, { id, ...n }); return nodes.get(id); };
  const edge = (from, to, kind, ev) => {
    if (from === to) return;
    const e = { from, to, kind, ...ev };
    (out.get(from) ?? out.set(from, []).get(from)).push(e);
    (inn.get(to) ?? inn.set(to, []).get(to)).push(e);
  };
  for (const [id, d] of Object.entries(graph.decls)) node(id, { label: `${d.name}`, file: d.file, line: d.start, end: d.end, kind: d.kind, test: !!files[d.file]?.test });
  for (const r of graph.refs) edge(r.from, r.to, r.kind === "type" ? "type" : "ref", { file: graph.decls[r.from]?.file, line: r.line, count: r.count });
  // Languages without a declaration graph (Python, Go) get one node per file and their import edges.
  const covered = new Set(Object.values(graph.decls).map((d) => d.file));
  for (const [f, r] of Object.entries(files)) if (!covered.has(f)) node(f, { label: path.posix.basename(f), file: f, line: 1, end: r.loc, kind: "File", test: !!r.test });
  for (const e of fileEdges) if (!covered.has(e.from) && !covered.has(e.to)) edge(e.from, e.to, e.typeOnly ? "type" : "ref", { file: e.from, names: e.names });
  if (units) {
    for (const L of units.layers) {
      const n = node(L.id, { label: L.name, file: L.file, line: L.start, end: L.end, kind: "Layer", test: !!files[L.file]?.test });
      n.layer = L;
      const parent = L.id.replace(/\.[^.#/]+$/, "");
      if (parent !== L.id && nodes.has(parent)) edge(parent, L.id, "member", { file: L.file, line: L.start });
      for (const c of L.composes) edge(L.id, c, "composes", { file: L.file, line: L.start });
      for (const p of L.provides) edge(L.id, p, "provides", { file: L.file, line: L.start });
    }
    for (const x of units.externals) node(`external:${x.name}`, { label: x.name, kind: "External", module: x.module });
    for (const s of units.services) {
      const n = node(s.id, {});
      n.service = s;
      // The Effect indirection: code that yields a service runs whichever layer provides it.
      for (const p of s.providedBy) edge(s.id, p, "provided-by", { file: nodes.get(p)?.file, line: nodes.get(p)?.line });
      for (const p of s.providedInline ?? []) edge(s.id, p, "provided-by", { file: nodes.get(p)?.file, line: nodes.get(p)?.line });
    }
    for (const u of units.uses) edge(u.from, u.to, "yields", { file: u.file, line: u.line, count: u.count });
    for (const e of units.entries) {
      const id = `entry:${e.kind}:${e.file}:${e.line}`;
      node(id, { label: `${e.kind} ${e.label}`, file: e.file, line: e.line, kind: "Entry", entry: e });
      edge(id, e.unit, "runs", { file: e.file, line: e.line });
    }
  }
  return { atlas, graph, units, files, fileEdges, nodes, out, inn };
}

// --- Resolving what the user named ------------------------------------------------------------------
function resolveThing(ix, q) {
  if (ix.nodes.has(q)) return { ids: [q], label: q };
  if (ix.nodes.has(`external:${q}`)) return { ids: [`external:${q}`], label: q };
  const ext = [...ix.nodes.values()].filter((n) => n.kind === "External" && (n.label === q || n.label.split(".").pop() === q || n.label.startsWith(q + ".")));
  if (ext.length) return { ids: ext.map((n) => n.id), label: ext[0].label };
  const byName = [...ix.nodes.values()].filter((n) => n.label === q && n.kind !== "Entry");
  if (byName.length) {
    const prod = byName.filter((n) => !n.test);
    const pick = prod.length ? prod : byName;
    // A name shared by a service class and other things resolves to the service.
    const svc = pick.filter((n) => n.service);
    if (svc.length === 1 || pick.length === 1) return { ids: [(svc[0] ?? pick[0]).id], label: q };
    return { ambiguous: pick.map((n) => n.id) };
  }
  const files = Object.keys(ix.files).filter((f) => f === q || f.endsWith("/" + q));
  if (files.length === 1) return { ids: [...ix.nodes.values()].filter((n) => n.file === files[0] && n.kind !== "Entry").map((n) => n.id), label: files[0], file: files[0] };
  if (files.length > 1) return { ambiguous: files };
  const mod = Object.keys(ix.files).filter((f) => ix.files[f].module === q || f.startsWith(q.replace(/\/$/, "") + "/"));
  if (mod.length) return { ids: [...ix.nodes.values()].filter((n) => mod.includes(n.file) && n.kind !== "Entry").map((n) => n.id), label: q, module: q, filesIn: mod };
  return { ids: [] };
}
function must(ix, q) {
  const r = resolveThing(ix, q);
  if (r.ambiguous) throw new Error(`"${q}" is ambiguous; use one of:\n  ${r.ambiguous.slice(0, 20).join("\n  ")}`);
  if (!r.ids.length) throw new Error(`nothing in the graph matches "${q}" (try a declaration name, a file path or a module)`);
  return r;
}

const show = (ix, id) => {
  const n = ix.nodes.get(id);
  if (!n) return id;
  if (n.kind === "External") return `${n.label} (external, ${n.module})`;
  if (n.kind === "Entry") return n.label;
  return `${n.label}  ${n.file}:${n.line}${n.service ? "  [service]" : n.kind === "Layer" ? "  [layer]" : ""}`;
};
const evid = (e) => (e.file ? (e.line ? `${e.file}:${e.line}` : `import in ${e.file}`) : "");
const VERB = { ref: "uses", type: "uses the type", composes: "composes", provides: "provides", "provided-by": "is provided by", yields: "yields", runs: "runs", member: "has member" };

// --- Commands ----------------------------------------------------------------------------------------
export function query(atlas, cmd, args, opts) {
  const ix = loadIndex(atlas);
  const kinds = new Set(["ref", "composes", "provided-by", "yields", "runs", "member", ...(opts.types ? ["type"] : [])]);
  const noTests = (id) => !ix.nodes.get(id)?.test || opts.tests;
  const lines = [];
  const say = (s = "") => lines.push(s);
  const json = (v) => ({ json: v, text: JSON.stringify(v, null, 2) });

  if (cmd === "path") {
    const a = must(ix, args[0]), b = must(ix, args[1]);
    const goal = new Set(b.ids);
    const prev = new Map(a.ids.map((id) => [id, null]));
    let q = [...a.ids], hit = null;
    while (q.length && !hit) {
      const next = [];
      for (const id of q) for (const e of ix.out.get(id) ?? []) {
        if (!kinds.has(e.kind) || prev.has(e.to) || !noTests(e.to)) continue;
        prev.set(e.to, e);
        if (goal.has(e.to)) { hit = e.to; break; }
        next.push(e.to);
      }
      q = next;
    }
    if (!hit) { say(`No path from ${a.label} to ${b.label}${opts.types ? "" : " over value references (try --types)"}.`); return { text: lines.join("\n"), json: { path: null } }; }
    const chain = [];
    for (let e = prev.get(hit); e; e = prev.get(e.from)) chain.unshift(e);
    if (opts.json) return json({ from: args[0], to: args[1], steps: chain.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evid(e) })) });
    say(`${show(ix, chain[0].from)}`);
    for (const e of chain) say(`  ${VERB[e.kind]} → ${show(ix, e.to)}${e.kind === "ref" || e.kind === "yields" ? `   (at ${evid(e)})` : ""}`);
    return { text: lines.join("\n") };
  }

  if (cmd === "who-provides") {
    const r = must(ix, args[0]);
    const res = r.ids.map((id) => {
      const n = ix.nodes.get(id);
      const providers = (ix.out.get(id) ?? []).filter((e) => e.kind === "provided-by").map((e) => e.to);
      return { service: id, providers: providers.map((p) => ({ id: p, test: !!ix.nodes.get(p)?.test, composedInto: chainUp(ix, p) })), external: n?.kind === "External" };
    });
    if (opts.json) return json(res);
    for (const s of res) {
      say(show(ix, s.service));
      if (!s.providers.length) say(s.external ? "  provided by the platform at runtime; layers that require it:" : "  no layer in the repository provides it");
      if (s.external) for (const e of ix.inn.get(s.service) ?? []) if (e.kind === "yields" && noTests(e.from)) say(`    ${show(ix, e.from)}`);
      for (const p of s.providers) {
        if (p.test && !opts.tests) continue;
        say(`  provided by ${show(ix, p.id)}${p.test ? "  (test)" : ""}`);
        for (const c of p.composedInto) say(`    ↑ ${c}`);
      }
    }
    return { text: lines.join("\n") };
  }

  if (cmd === "uses") {
    const r = must(ix, args[0]);
    const set = new Set(r.ids);
    // One row per user; a `yield*` says more than the plain reference it implies.
    const rank = { yields: 0, composes: 1, runs: 1, "provided-by": 1, ref: 2, type: 3, member: 4 };
    const best = new Map();
    for (const e of r.ids.flatMap((id) => ix.inn.get(id) ?? [])) {
      if (set.has(e.from) || !(kinds.has(e.kind) || e.kind === "type") || !noTests(e.from)) continue;
      const cur = best.get(e.from);
      if (!cur || rank[e.kind] < rank[cur.kind]) best.set(e.from, e);
    }
    const users = [...best.values()];
    if (opts.json) return json(users.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evid(e) })));
    say(`${users.length} direct users of ${r.label}:`);
    for (const e of users.sort((x, y) => (x.file ?? "").localeCompare(y.file ?? ""))) say(`  ${show(ix, e.from)}  ${VERB[e.kind]}${e.to !== r.ids[0] && r.ids.length > 1 ? ` ${ix.nodes.get(e.to)?.label}` : ""}  (${evid(e)})`);
    return { text: lines.join("\n") };
  }

  if (cmd === "blast") {
    const r = must(ix, args[0]);
    const depth = +(opts.depth ?? 99);
    const seen = new Map(r.ids.map((id) => [id, 0]));
    let q = [...r.ids];
    for (let d = 1; d <= depth && q.length; d++) {
      const next = [];
      for (const id of q) for (const e of ix.inn.get(id) ?? []) if ((kinds.has(e.kind) || e.kind === "type") && !seen.has(e.from) && noTests(e.from)) { seen.set(e.from, d); next.push(e.from); }
      q = next;
    }
    for (const id of r.ids) seen.delete(id);
    const byModule = {};
    for (const [id, d] of seen) {
      const n = ix.nodes.get(id);
      const m = n?.kind === "Entry" ? "entry points" : ix.files[n?.file]?.module ?? "(other)";
      (byModule[m] ??= []).push({ id, depth: d });
    }
    const filesHit = new Set([...seen.keys()].map((id) => ix.nodes.get(id)?.file).filter(Boolean));
    if (opts.json) return json({ target: r.label, declarations: seen.size, files: filesHit.size, byModule });
    say(`Changing ${r.label} can affect ${seen.size} declarations in ${filesHit.size} files (value references, yields, compositions${opts.types ? ", types" : ""}; tests excluded):`);
    for (const [m, xs] of Object.entries(byModule).sort((a, b) => b[1].length - a[1].length)) {
      const direct = xs.filter((x) => x.depth === 1).map((x) => ix.nodes.get(x.id)?.label);
      say(`  ${m}: ${xs.length}${direct.length ? `  (direct: ${direct.slice(0, 6).join(", ")}${direct.length > 6 ? ", …" : ""})` : ""}`);
    }
    return { text: lines.join("\n") };
  }

  if (cmd === "why") {
    const a = must(ix, args[0]), b = must(ix, args[1]);
    const bs = new Set(b.ids);
    const es = a.ids.filter(noTests).flatMap((id) => (ix.out.get(id) ?? []).filter((e) => bs.has(e.to) && (kinds.has(e.kind) || e.kind === "type")));
    const fileEs = ix.fileEdges.filter((e) => (opts.tests || !ix.files[e.from]?.test) && (a.file ? e.from === a.file : a.filesIn ? a.filesIn.includes(e.from) : false) && (b.file ? e.to === b.file : b.filesIn ? b.filesIn.includes(e.to) : false));
    if (opts.json) return json({ references: es.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evid(e) })), imports: fileEs });
    say(`${a.label} → ${b.label}: ${es.length} declaration-level edges${fileEs.length ? `, ${fileEs.length} file imports` : ""}`);
    for (const e of es) say(`  ${ix.nodes.get(e.from)?.label} ${VERB[e.kind]} ${ix.nodes.get(e.to)?.label}  (${evid(e)})`);
    for (const e of fileEs.slice(0, 30)) say(`  import ${e.from} → ${e.to}: ${e.names.join(", ")}${e.typeOnly ? " (types only)" : ""}`);
    if (!es.length && !fileEs.length) say("  no direct edge; try `atlas query path`");
    return { text: lines.join("\n") };
  }

  if (cmd === "cycles") {
    const fileG = {};
    for (const e of ix.fileEdges) if (!ix.files[e.from]?.test && (!e.typeOnly || opts.types)) (fileG[e.from] ??= []).push(e.to);
    const modG = {};
    for (const [f, tos] of Object.entries(fileG)) for (const t of tos) { const a = ix.files[f].module, b = ix.files[t]?.module; if (b && a !== b) (modG[a] ??= new Set()).add(b); }
    const fileC = scc(fileG).filter((c) => c.length > 1);
    const modC = scc(Object.fromEntries(Object.entries(modG).map(([k, v]) => [k, [...v]]))).filter((c) => c.length > 1);
    if (opts.json) return json({ fileCycles: fileC, moduleCycles: modC });
    say(`${modC.length} module cycles, ${fileC.length} file cycles (runtime imports${opts.types ? " and type-only imports" : "; type-only imports ignored"})`);
    for (const c of modC) say(`  modules: ${c.join(" ⇄ ")}`);
    for (const c of fileC.slice(0, 30)) say(`  files: ${c.join(" ⇄ ")}`);
    return { text: lines.join("\n") };
  }

  if (cmd === "entries") {
    const es = ix.units?.entries ?? [];
    if (opts.json) return json(es);
    if (!es.length) say("No entry points found (only the Effect adapter reports them so far); see facts/inventory.json entryCandidates.");
    for (const e of es) say(`  ${e.kind.padEnd(10)} ${e.label.slice(0, 70).padEnd(70)} ${e.file}:${e.line}`);
    return { text: lines.join("\n") };
  }

  if (cmd === "map") {
    const words = String(opts.focus ?? args.join(" ")).toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [];
    const prod = Object.keys(ix.files).filter((f) => !ix.files[f].test);
    const score = (f) => words.reduce((s, w) => s + (f.toLowerCase().includes(w) ? 3 : 0) + ix.files[f].defs.filter((d) => d.name.toLowerCase().includes(w)).length, 0);
    const seed = Object.fromEntries(prod.map((f) => [f, score(f)]));
    const tot = Object.values(seed).reduce((a, b) => a + b, 0);
    if (!tot) return { text: `No file or definition matches ${JSON.stringify(words)}.` };
    const idx = Object.fromEntries(prod.map((f, i) => [f, i]));
    const outs = prod.map(() => []);
    for (const e of ix.fileEdges) if (e.from in idx && e.to in idx) outs[idx[e.from]].push([idx[e.to], Math.sqrt(e.weight)]);
    // Personalized PageRank, walking both ways so callers of matching code rank too.
    const both = prod.map(() => []);
    outs.forEach((o, i) => o.forEach(([j, w]) => { both[i].push([j, w]); both[j].push([i, w]); }));
    const p = prod.map((f) => seed[f] / tot);
    let rank = [...p];
    for (let it = 0; it < 50; it++) {
      const next = p.map((x) => 0.3 * x);
      both.forEach((o, i) => { const s = o.reduce((a, [, w]) => a + w, 0); if (s) for (const [j, w] of o) next[j] += 0.7 * rank[i] * (w / s); else next[i] += 0.7 * rank[i]; });
      rank = next;
    }
    const top = prod.map((f, i) => [f, rank[i]]).sort((a, b) => b[1] - a[1]).slice(0, +(opts.limit ?? 20));
    if (opts.json) return json(top.map(([f, r]) => ({ file: f, score: +r.toFixed(4), matched: seed[f] > 0 })));
    say(`Files most related to ${JSON.stringify(words.join(" "))} (personalized PageRank over imports):`);
    for (const [f, r] of top) {
      const defs = ix.files[f].defs.filter((d) => words.some((w) => d.name.toLowerCase().includes(w))).slice(0, 4).map((d) => `${d.name}:${d.start}`);
      say(`  ${r.toFixed(4)}  ${f}${defs.length ? `  (${defs.join(", ")})` : ""}`);
    }
    return { text: lines.join("\n") };
  }
  throw new Error("usage: atlas query <path|who-provides|uses|blast|why|cycles|entries|map> … [--json] [--types] [--tests]");
}

// The composition chain from a layer up to whatever composes it, ending at an entry when there is one.
function chainUp(ix, id, seen = new Set()) {
  const ups = (ix.inn.get(id) ?? []).filter((e) => (e.kind === "composes" || e.kind === "member" || e.kind === "runs") && !ix.nodes.get(e.from)?.test);
  if (!ups.length || seen.has(id)) return [];
  seen.add(id);
  const e = ups[0];
  return [`${ix.nodes.get(e.from)?.kind === "Entry" ? ix.nodes.get(e.from).label : `${ix.nodes.get(e.from)?.label} (${e.file}:${ix.nodes.get(e.from)?.line})`}`, ...chainUp(ix, e.from, seen)];
}

// Tarjan's strongly connected components.
function scc(g) {
  let i = 0;
  const idx = {}, low = {}, on = new Set(), st = [], out = [];
  const nodes = new Set([...Object.keys(g), ...Object.values(g).flat()]);
  const strong = (v) => {
    idx[v] = low[v] = i++; st.push(v); on.add(v);
    for (const w of g[v] ?? []) {
      if (!(w in idx)) { strong(w); low[v] = Math.min(low[v], low[w]); }
      else if (on.has(w)) low[v] = Math.min(low[v], idx[w]);
    }
    if (low[v] === idx[v]) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v); out.push(c.sort()); }
  };
  for (const v of nodes) if (!(v in idx)) strong(v);
  return out;
}
