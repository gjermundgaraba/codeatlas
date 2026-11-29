// The structural questions behind `atlas query`, the site's Explore and matrix pages, and `query:` embeds.
// Pure functions over the facts that `atlas analyze` writes; no Node APIs, so the site ships this file
// unchanged (assets/query-core.mjs) and the browser answers with the same code as the CLI.
//
//   buildIndex(facts)          facts = { graph, units, files, fileEdges, components?, moduleOrder? }
//   ask(ix, q, params, opts)   one answer: { q, title, summary, rows, empty, json } or { error, choices }
//   answerText / answerHtml    render an answer for the terminal or the page
//   matrix(ix, opts)           the layered dependency structure matrix (module, component or unit level)
//   catalog(ix)                every thing a question can be about, for pickers
//   packFacts / unpackFacts    the compact form the site ships as data/explore.json
//
// A thing is a declaration id (path#Name), a declaration name (Outbox), a file path or suffix, a module
// (apps/api/src/billing), an external service (SqlClient), or an explicit group: module:<m>, file:<f>,
// component:<id> (atlas.json model.components) or unit:<service id> (an Effect service with its layers).

export const QUESTIONS = [
  { q: "uses", ask: "Who uses {thing}?", args: ["thing"], opts: ["types", "tests"], help: "Direct users: references, yield*s, compositions." },
  { q: "blast", ask: "What can break if {thing} changes?", args: ["thing"], opts: ["types", "tests", "depth"], help: "Everything that can reach it, grouped by module." },
  { q: "who-provides", ask: "Who provides {thing}?", args: ["thing"], opts: ["tests"], help: "The layers that provide a service and the composition chain up to an entry point.", needs: "service" },
  { q: "path", ask: "How does {thing} reach {to}?", args: ["thing", "to"], opts: ["types", "tests"], help: "The shortest chain of references, yields and compositions." },
  { q: "why", ask: "Why does {thing} depend on {to}?", args: ["thing", "to"], opts: ["tests"], help: "Every direct edge from one to the other." },
  { q: "entries", ask: "Where does the program start?", args: [], opts: [], help: "Main functions, routes, workers and background processes." },
  { q: "cycles", ask: "Which modules and files import each other in a cycle?", args: [], opts: ["types"], help: "Strongly connected components of the runtime import graph." },
  { q: "map", ask: "Which files matter for {focus}?", args: ["focus"], opts: ["limit"], help: "The repo map re-ranked toward files that match the words." },
];
export const QUESTION = Object.fromEntries(QUESTIONS.map((x) => [x.q, x]));

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// --- Index -------------------------------------------------------------------------------------------
export function buildIndex({ graph, units = null, files = {}, fileEdges = [], components = null, moduleOrder = [] }) {
  graph ??= { decls: {}, refs: [] };
  const nodes = new Map(); // id -> {id, label, file, line, end, kind, test}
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
  for (const [f, r] of Object.entries(files)) if (!covered.has(f)) node(f, { label: base(f), file: f, line: 1, end: r.loc, kind: "File", test: !!r.test });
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
      for (const p of [...s.providedBy, ...(s.providedInline ?? [])]) edge(s.id, p, "provided-by", { file: nodes.get(p)?.file, line: nodes.get(p)?.line });
    }
    for (const u of units.uses) edge(u.from, u.to, "yields", { file: u.file, line: u.line, count: u.count });
    for (const e of units.entries) {
      const id = `entry:${e.kind}:${e.file}:${e.line}`;
      node(id, { label: `${e.kind} ${e.label}`, file: e.file, line: e.line, kind: "Entry", entry: e });
      edge(id, e.unit, "runs", { file: e.file, line: e.line });
    }
  }
  const modIndex = new Map(moduleOrder.map((m, i) => [m, i]));
  return { graph, units, files, fileEdges, components, moduleOrder, modIndex, nodes, out, inn, covered };
}

// --- Resolving what the user named ------------------------------------------------------------------
const GROUP_RE = /^(module|file|component|unit):(.+)$/;
export function resolveThing(ix, q) {
  q = String(q ?? "").trim();
  if (!q) return { ids: [] };
  const inFiles = (set) => [...ix.nodes.values()].filter((n) => n.kind !== "Entry" && n.file && set.has(n.file)).map((n) => n.id);
  const g = q.match(GROUP_RE);
  if (g) {
    const [, kind, v] = g;
    if (kind === "unit") {
      const ids = unitMembers(ix, v);
      return ids.length ? { ids, label: ix.nodes.get(v)?.label ?? v, group: "unit", key: v } : { ids: [] };
    }
    const fs = Object.keys(ix.files).filter((f) => (kind === "file" ? f === v : kind === "module" ? ix.files[f].module === v : ix.components?.[f] === v));
    if (!fs.length) return { ids: [] };
    const set = new Set(fs);
    return { ids: inFiles(set), label: v, group: kind, key: v, filesIn: set, ...(kind === "file" ? { file: v } : {}), ...(kind === "module" ? { module: v } : {}) };
  }
  if (ix.nodes.has(q)) return { ids: [q], label: ix.nodes.get(q).kind === "File" ? q : ix.nodes.get(q).label };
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
  if (files.length === 1) return { ids: inFiles(new Set(files)), label: files[0], file: files[0], filesIn: new Set(files) };
  if (files.length > 1) return { ambiguous: files.map((f) => `file:${f}`) };
  const prefix = q.replace(/\/$/, "") + "/";
  const mod = Object.keys(ix.files).filter((f) => ix.files[f].module === q || f.startsWith(prefix));
  if (mod.length) { const set = new Set(mod); return { ids: inFiles(set), label: q, module: q, filesIn: set }; }
  return { ids: [] };
}
class Unresolved extends Error { constructor(msg, choices = []) { super(msg); this.choices = choices; } }
function must(ix, q, what = "thing") {
  if (!String(q ?? "").trim()) throw new Unresolved(`name a ${what}`);
  const r = resolveThing(ix, q);
  if (r.ambiguous) throw new Unresolved(`"${q}" is ambiguous; use one of:\n  ${r.ambiguous.slice(0, 20).join("\n  ")}`, r.ambiguous.slice(0, 20));
  if (!r.ids.length) throw new Unresolved(`nothing in the graph matches "${q}" (try a declaration name, a file path or a module)`);
  return r;
}

// An Effect service as a unit: its class, its class's members, and the layers that provide it.
function unitMembers(ix, id) {
  const n = ix.nodes.get(id);
  if (n?.kind === "External") return [id];
  if (!n?.service) return [];
  return [...unitOwners(ix)].filter(([, s]) => s === id).map(([m]) => m);
}
function unitOwners(ix) {
  if (ix._units) return ix._units;
  const own = new Map();
  for (const s of ix.units?.services ?? []) {
    own.set(s.id, s.id);
    for (const p of [...s.providedBy, ...(s.providedInline ?? [])]) if (!own.has(p)) own.set(p, s.id);
  }
  for (const n of ix.nodes.values()) {
    if (n.kind === "External") own.set(n.id, n.id);
    // Class members such as `Outbox.layer` belong to the class's service.
    const parent = n.id.replace(/\.[^.#/]+$/, "");
    if (parent !== n.id && own.has(parent) && !own.has(n.id)) own.set(n.id, own.get(parent));
  }
  return (ix._units = own);
}

// --- Matrix levels: which group a node belongs to, and which edges count between groups ---------------
export const LEVELS = {
  module: { label: "Modules", owner: (ix) => (n) => (n.file ? ix.files[n.file]?.module : undefined), edge: (e) => e.kind === "ref" || e.kind === "type" },
  component: { label: "Components", owner: (ix) => (n) => (n.file ? ix.components?.[n.file] : undefined), edge: (e) => e.kind === "ref" || e.kind === "type" },
  // Between services, a reference into another service's class or layers, or a yield* of an external.
  unit: { label: "Effect services", owner: (ix) => { const own = unitOwners(ix); return (n) => own.get(n.id); }, edge: (e, ix) => e.kind === "ref" || e.kind === "type" || (e.kind === "yields" && ix.nodes.get(e.to)?.kind === "External") },
};
export function levels(ix) {
  return Object.keys(LEVELS).filter((l) => l === "module" || (l === "component" ? ix.components && Object.keys(ix.components).length : ix.units?.services?.length));
}

const show = (ix, id) => {
  const n = ix.nodes.get(id);
  if (!n) return id;
  if (n.kind === "External") return `${n.label} (external, ${n.module})`;
  if (n.kind === "Entry") return n.label;
  return `${n.label}  ${n.file}:${n.line}${n.service ? "  [service]" : n.kind === "Layer" ? "  [layer]" : ""}`;
};
const evOf = (e) => (e.file ? { file: e.file, line: e.line } : null);
const VERB = { ref: "uses", type: "uses the type", composes: "composes", provides: "provides", "provided-by": "is provided by", yields: "yields", runs: "runs", member: "has member" };

// --- Questions ---------------------------------------------------------------------------------------
// Rows are lists of parts: strings, {node: id}, {thing: q, label}, {ev: {file, line}}, {code: s}.
// A row may carry `depth` (indent) and `detail` (more rows, collapsed on the page, left out in text).
export function ask(ix, q, params = {}, opts = {}) {
  try { return answer(ix, q, params, opts); }
  catch (e) { if (e instanceof Unresolved) return { q, error: e.message, choices: e.choices }; throw e; }
}

function answer(ix, q, params, opts) {
  const kinds = new Set(["ref", "composes", "provided-by", "yields", "runs", "member", ...(opts.types ? ["type"] : [])]);
  const noTests = (id) => !ix.nodes.get(id)?.test || opts.tests;
  const rows = [];
  const row = (...parts) => { const r = { parts }; rows.push(r); return r; };
  const res = (title, summary, json, empty = false) => ({ q, title, summary, rows, json, empty });

  if (q === "path") {
    const a = must(ix, params.thing, "start"), b = must(ix, params.to, "goal");
    const goal = new Set(b.ids);
    const starts = a.ids.filter(noTests).length ? a.ids.filter(noTests) : a.ids;
    const prev = new Map(starts.map((id) => [id, null]));
    let frontier = [...starts], hit = null;
    while (frontier.length && !hit) {
      const next = [];
      for (const id of frontier) for (const e of ix.out.get(id) ?? []) {
        if (!kinds.has(e.kind) || prev.has(e.to) || !noTests(e.to)) continue;
        prev.set(e.to, e);
        if (goal.has(e.to)) { hit = e.to; break; }
        next.push(e.to);
      }
      frontier = next;
    }
    const title = `How does ${a.label} reach ${b.label}?`;
    if (!hit) return res(title, `No path from ${a.label} to ${b.label}${opts.types ? "" : " over value references (try --types)"}.`, { from: params.thing, to: params.to, path: null }, true);
    const chain = [];
    for (let e = prev.get(hit); e; e = prev.get(e.from)) chain.unshift(e);
    row({ node: chain[0].from });
    for (const e of chain) Object.assign(row(`${VERB[e.kind]} → `, { node: e.to }, ...(e.kind === "ref" || e.kind === "yields" || e.kind === "type" ? [{ ev: evOf(e), at: true }] : [])), { depth: 1 });
    return res(title, `${chain.length} step${chain.length === 1 ? "" : "s"} from ${a.label} to ${b.label}:`, { from: params.thing, to: params.to, steps: chain.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evText(e) })) });
  }

  if (q === "who-provides") {
    const r = must(ix, params.thing, "service");
    const svcIds = r.ids.filter((id) => ix.nodes.get(id)?.service || ix.nodes.get(id)?.kind === "External");
    if (!svcIds.length) throw new Unresolved(`${r.label} is not an Effect service or external; who-provides answers for services`);
    const list = svcIds.map((id) => {
      const providers = (ix.out.get(id) ?? []).filter((e) => e.kind === "provided-by").map((e) => e.to);
      return { service: id, providers: providers.map((p) => ({ id: p, test: !!ix.nodes.get(p)?.test, composedInto: chainUp(ix, p) })), external: ix.nodes.get(id)?.kind === "External" };
    });
    let found = 0;
    for (const s of list) {
      row({ node: s.service });
      if (!s.providers.length) Object.assign(row(s.external ? "provided by the platform at runtime; layers that require it:" : "no layer in the repository provides it"), { depth: 1 });
      if (s.external) for (const e of ix.inn.get(s.service) ?? []) if (e.kind === "yields" && noTests(e.from)) { found++; Object.assign(row({ node: e.from }, { ev: evOf(e), at: true, hide: true }), { depth: 2 }); }
      for (const p of s.providers) {
        if (p.test && !opts.tests) continue;
        found++;
        Object.assign(row("provided by ", { node: p.id }, p.test ? "  (test)" : ""), { depth: 1 });
        for (const c of p.composedInto) Object.assign(row("↑ ", c.entry ? { node: c.id, plain: true } : { node: c.id, at: c.line }), { depth: 2 });
      }
    }
    const json = list.map((s) => ({ ...s, providers: s.providers.map((p) => ({ ...p, composedInto: p.composedInto.map((c) => c.text) })) }));
    return res(`Who provides ${r.label}?`, "", json, !found);
  }

  if (q === "uses") {
    const r = must(ix, params.thing);
    const set = new Set(r.ids);
    // One row per user; a `yield*` says more than the plain reference it implies.
    const rank = { yields: 0, composes: 1, runs: 1, "provided-by": 1, ref: 2, type: 3, member: 4 };
    const best = new Map();
    for (const e of r.ids.flatMap((id) => ix.inn.get(id) ?? [])) {
      if (set.has(e.from) || !(kinds.has(e.kind) || e.kind === "type") || !noTests(e.from)) continue;
      const cur = best.get(e.from);
      if (!cur || rank[e.kind] < rank[cur.kind]) best.set(e.from, e);
    }
    const users = [...best.values()].sort((x, y) => (x.file ?? "").localeCompare(y.file ?? ""));
    for (const e of users) row({ node: e.from }, `  ${VERB[e.kind]}${e.to !== r.ids[0] && r.ids.length > 1 ? ` ${ix.nodes.get(e.to)?.label}` : ""}  `, { ev: evOf(e), paren: true });
    return res(`Who uses ${r.label}?`, `${users.length} direct users of ${r.label}:`, users.map((e) => ({ from: e.from, to: e.to, kind: e.kind, evidence: evText(e) })), !users.length);
  }

  if (q === "blast") {
    const r = must(ix, params.thing);
    const depth = +(opts.depth ?? 99);
    const seen = new Map(r.ids.map((id) => [id, 0]));
    let frontier = [...r.ids];
    for (let d = 1; d <= depth && frontier.length; d++) {
      const next = [];
      for (const id of frontier) for (const e of ix.inn.get(id) ?? []) if ((kinds.has(e.kind) || e.kind === "type") && !seen.has(e.from) && noTests(e.from)) { seen.set(e.from, d); next.push(e.from); }
      frontier = next;
    }
    for (const id of r.ids) seen.delete(id);
    const byModule = {};
    for (const [id, d] of seen) {
      const n = ix.nodes.get(id);
      const m = n?.kind === "Entry" ? "entry points" : ix.files[n?.file]?.module ?? "(other)";
      (byModule[m] ??= []).push({ id, depth: d });
    }
    const filesHit = new Set([...seen.keys()].map((id) => ix.nodes.get(id)?.file).filter(Boolean));
    for (const [m, xs] of Object.entries(byModule).sort((a, b) => b[1].length - a[1].length)) {
      const direct = xs.filter((x) => x.depth === 1);
      const parts = [m === "entry points" || m === "(other)" ? m : { thing: `module:${m}`, label: m }, `: ${xs.length}`];
      if (direct.length) { parts.push("  (direct: "); direct.slice(0, 6).forEach((x, i) => parts.push(...(i ? [", "] : []), { node: x.id, plain: true })); parts.push(direct.length > 6 ? ", …)" : ")"); }
      row(...parts).detail = xs.sort((a, b) => a.depth - b.depth).map((x) => ({ parts: [{ node: x.id }, `  ${x.depth === 1 ? "direct" : `${x.depth} steps away`}`] }));
    }
    return res(`What can break if ${r.label} changes?`, `Changing ${r.label} can affect ${seen.size} declarations in ${filesHit.size} files (value references, yields, compositions${opts.types ? ", types" : ""}; tests ${opts.tests ? "included" : "excluded"}):`, { target: r.label, declarations: seen.size, files: filesHit.size, byModule });
  }

  if (q === "why") {
    const a = must(ix, params.thing), b = must(ix, params.to);
    const bs = new Set(b.ids);
    // Between two groups of one matrix level, the edges that level counts; otherwise every kind of edge.
    const lvl = a.group && a.group === b.group && LEVELS[a.group === "file" ? "module" : a.group];
    const keep = (e) => (lvl ? lvl.edge(e, ix) && noTests(e.to) : kinds.has(e.kind) || e.kind === "type");
    const es = a.ids.filter(noTests).flatMap((id) => (ix.out.get(id) ?? []).filter((e) => bs.has(e.to) && keep(e)));
    // File imports add evidence only where the declaration graph does not already consist of them.
    const fileEs = a.filesIn && b.filesIn ? ix.fileEdges.filter((e) => ix.covered.has(e.from) && (opts.tests || !ix.files[e.from]?.test) && a.filesIn.has(e.from) && b.filesIn.has(e.to)) : [];
    const count = (k) => es.filter((e) => (k === "type") === (e.kind === "type")).reduce((s, e) => s + (e.count ?? 1), 0);
    for (const e of es) row({ node: e.from, plain: true }, ` ${VERB[e.kind]} `, { node: e.to, plain: true }, `${(e.count ?? 1) > 1 ? ` ×${e.count}` : ""}  `, { ev: evOf(e), paren: true });
    for (const e of fileEs.slice(0, 30)) row("import ", { thing: `file:${e.from}`, label: e.from }, " → ", { thing: `file:${e.to}`, label: e.to }, `: ${e.names.join(", ")}${e.typeOnly ? " (types only)" : ""}`);
    if (!es.length && !fileEs.length) row("no direct edge; try `atlas query path`");
    const summary = `${a.label} → ${b.label}: ${es.length} declaration-level edges${lvl ? ` (${count("value")} value and ${count("type")} type-only references)` : ""}${fileEs.length ? `, ${fileEs.length} file imports` : ""}`;
    return res(`Why does ${a.label} depend on ${b.label}?`, summary, { references: es.map((e) => ({ from: e.from, to: e.to, kind: e.kind, count: e.count ?? 1, evidence: evText(e) })), imports: fileEs }, !es.length && !fileEs.length);
  }

  if (q === "cycles") {
    const { fileC, modC } = importCycles(ix, opts);
    for (const c of modC) row("modules: ", ...c.flatMap((m, i) => [...(i ? [" ⇄ "] : []), { thing: `module:${m}`, label: m }]));
    for (const c of fileC.slice(0, 30)) row("files: ", ...c.flatMap((f, i) => [...(i ? [" ⇄ "] : []), { thing: `file:${f}`, label: f }]));
    return res("Which modules and files import each other in a cycle?", `${modC.length} module cycles, ${fileC.length} file cycles (runtime imports${opts.types ? " and type-only imports" : "; type-only imports ignored"})`, { fileCycles: fileC, moduleCycles: modC });
  }

  if (q === "entries") {
    const es = ix.units?.entries ?? [];
    for (const e of es) Object.assign(row({ code: e.kind.padEnd(10) }, " ", { text: e.label.slice(0, 70).padEnd(70) }, " ", { ev: { file: e.file, line: e.line } }, ...(e.unit && ix.nodes.has(e.unit) ? [{ text: " runs ", hide: true, html: true }, { node: e.unit, plain: true, hide: true }] : [])), { depth: 1 });
    return res("Where does the program start?", es.length ? "" : "No entry points found (only the Effect adapter reports them so far); see facts/inventory.json entryCandidates.", es, !es.length);
  }

  if (q === "map") {
    const focus = String(params.focus ?? "");
    const words = focus.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [];
    const top = repoMap(ix, words, +(opts.limit ?? 20));
    const title = `Which files matter for "${focus}"?`;
    if (!top) return res(title, `No file or definition matches ${JSON.stringify(words)}.`, [], true);
    for (const [f, r, seed] of top) {
      const defs = ix.files[f].defs.filter((d) => words.some((w) => d.name.toLowerCase().includes(w))).slice(0, 4);
      row({ code: r.toFixed(4) }, "  ", { thing: `file:${f}`, label: f }, ...(defs.length ? ["  (", ...defs.flatMap((d, i) => [...(i ? [", "] : []), { text: `${d.name}:${d.start}`, ev: { file: f, line: d.start }, label: d.name }]), ")"] : []));
    }
    return res(title, `Files most related to ${JSON.stringify(words.join(" "))} (personalized PageRank over imports):`, top.map(([f, r, seed]) => ({ file: f, score: +r.toFixed(4), matched: seed > 0 })));
  }
  throw new Unresolved(`unknown question "${q}"; ask one of ${QUESTIONS.map((x) => x.q).join(", ")}`);
}

const evText = (e) => (e.file ? (e.line ? `${e.file}:${e.line}` : `import in ${e.file}`) : "");

// The composition chain from a layer up to whatever composes it, ending at an entry when there is one.
function chainUp(ix, id, seen = new Set()) {
  const ups = (ix.inn.get(id) ?? []).filter((e) => (e.kind === "composes" || e.kind === "member" || e.kind === "runs") && !ix.nodes.get(e.from)?.test);
  if (!ups.length || seen.has(id)) return [];
  seen.add(id);
  const e = ups[0], n = ix.nodes.get(e.from);
  const entry = n?.kind === "Entry";
  return [{ id: e.from, entry, line: e.line, text: entry ? n.label : `${n?.label} (${e.file}:${n?.line})` }, ...chainUp(ix, e.from, seen)];
}

function importCycles(ix, opts) {
  const fileG = {};
  for (const e of ix.fileEdges) if (!ix.files[e.from]?.test && (!e.typeOnly || opts.types)) (fileG[e.from] ??= []).push(e.to);
  const modG = {};
  for (const [f, tos] of Object.entries(fileG)) for (const t of tos) { const a = ix.files[f].module, b = ix.files[t]?.module; if (b && a !== b) (modG[a] ??= new Set()).add(b); }
  return { fileC: scc(fileG).filter((c) => c.length > 1), modC: scc(Object.fromEntries(Object.entries(modG).map(([k, v]) => [k, [...v]]))).filter((c) => c.length > 1) };
}

function repoMap(ix, words, limit) {
  const prod = Object.keys(ix.files).filter((f) => !ix.files[f].test);
  const score = (f) => words.reduce((s, w) => s + (f.toLowerCase().includes(w) ? 3 : 0) + ix.files[f].defs.filter((d) => d.name.toLowerCase().includes(w)).length, 0);
  const seed = Object.fromEntries(prod.map((f) => [f, score(f)]));
  const tot = Object.values(seed).reduce((a, b) => a + b, 0);
  if (!tot) return null;
  const idx = Object.fromEntries(prod.map((f, i) => [f, i]));
  // Personalized PageRank, walking both ways so callers of matching code rank too.
  const both = prod.map(() => []);
  for (const e of ix.fileEdges) if (e.from in idx && e.to in idx) { const w = Math.sqrt(e.weight); both[idx[e.from]].push([idx[e.to], w]); both[idx[e.to]].push([idx[e.from], w]); }
  const p = prod.map((f) => seed[f] / tot);
  let rank = [...p];
  for (let it = 0; it < 50; it++) {
    const next = p.map((x) => 0.3 * x);
    both.forEach((o, i) => { const s = o.reduce((a, [, w]) => a + w, 0); if (s) for (const [j, w] of o) next[j] += 0.7 * rank[i] * (w / s); else next[i] += 0.7 * rank[i]; });
    rank = next;
  }
  return prod.map((f, i) => [f, rank[i], seed[f]]).sort((a, b) => b[1] - a[1]).slice(0, limit);
}

// Tarjan's strongly connected components (iterative, so deep graphs do not overflow the stack).
export function scc(g) {
  let i = 0;
  const idx = {}, low = {}, on = new Set(), st = [], out = [];
  const nodes = new Set([...Object.keys(g), ...Object.values(g).flat()]);
  for (const root of nodes) {
    if (root in idx) continue;
    const work = [[root, 0]];
    idx[root] = low[root] = i++; st.push(root); on.add(root);
    while (work.length) {
      const top = work[work.length - 1], [v] = top, ws = g[v] ?? [];
      if (top[1] < ws.length) {
        const w = ws[top[1]++];
        if (!(w in idx)) { idx[w] = low[w] = i++; st.push(w); on.add(w); work.push([w, 0]); }
        else if (on.has(w)) low[v] = Math.min(low[v], idx[w]);
        continue;
      }
      work.pop();
      if (work.length) { const u = work[work.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
      if (low[v] === idx[v]) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v); out.push(c.sort()); }
    }
  }
  return out;
}

// --- Dependency structure matrix ---------------------------------------------------------------------
// Rows and columns are the same groups, lowest layer first: the order is a topological sort of the
// strongly connected components of the value references, ties broken by facts/module-order.txt. Row
// uses column, so in a layered codebase every mark sits below the diagonal; a mark above it points
// upward and breaks the layering, and each cycle is a square block on the diagonal.
export function matrix(ix, { level = "module", tests = false } = {}) {
  const L = LEVELS[level];
  if (!L) throw new Error(`unknown level ${level}; use ${Object.keys(LEVELS).join(", ")}`);
  const own = L.owner(ix);
  const live = (n) => n && (tests || !n.test);
  const names = new Map(); // group -> first file (for ordering)
  for (const n of ix.nodes.values()) { if (!live(n) || n.kind === "Entry") continue; const o = own(n); if (o && !names.has(o)) names.set(o, n.file); }
  const cells = new Map();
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
      const c = cells.get(`${a}\t${b}`) ?? cells.set(`${a}\t${b}`, { from: a, to: b, value: 0, type: 0, edges: 0 }).get(`${a}\t${b}`);
      c[e.kind === "type" ? "type" : "value"] += e.count ?? 1;
      c.edges++;
    }
  }
  const rankOf = (g) => {
    if (level === "module") return ix.modIndex.get(g) ?? 1e6;
    const f = names.get(g);
    return f ? (ix.modIndex.get(ix.files[f]?.module) ?? 1e6) + 0.5 : -1; // externals sit below everything
  };
  const valueDeps = {};
  for (const c of cells.values()) if (c.value) (valueDeps[c.from] ??= []).push(c.to);
  const order = layerOrder([...names.keys()], valueDeps, (g) => [rankOf(g), g]);
  const pos = new Map(order.map((g, i) => [g, i]));
  const comps = scc(Object.fromEntries(order.map((g) => [g, valueDeps[g] ?? []])));
  const cycleOf = new Map();
  const cycles = comps.filter((c) => c.length > 1).map((c) => c.map((g) => pos.get(g)).sort((a, b) => a - b));
  cycles.forEach((c, k) => c.forEach((i) => cycleOf.set(i, k)));
  const label = (g) => (level === "unit" ? ix.nodes.get(g)?.label ?? g : g);
  const list = [...cells.values()].map((c) => {
    const i = pos.get(c.from), j = pos.get(c.to);
    const cyc = cycleOf.has(i) && cycleOf.get(i) === cycleOf.get(j);
    return { i, j, value: c.value, type: c.type, edges: c.edges, up: j > i, cycle: cyc };
  });
  return {
    level, label: L.label, tests,
    rows: order.map((g, i) => ({ key: g, label: label(g), thing: `${level}:${g}`, cycle: cycleOf.get(i) ?? null, kind: level === "unit" ? ix.nodes.get(g)?.kind ?? "Service" : level })),
    cells: list, cycles,
    upward: list.filter((c) => c.up && !c.cycle).length,
  };
}

// Kahn's algorithm over the condensation, dependencies first; `rank` breaks ties (lowest first).
export function layerOrder(names, deps, rank) {
  const cmp = (a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || String(x[1]).localeCompare(String(y[1])); };
  const named = new Set(names);
  const g = Object.fromEntries(names.map((n) => [n, (deps[n] ?? []).filter((d) => d !== n && named.has(d))]));
  const comps = scc(g).map((c) => c.sort(cmp));
  const compOf = new Map();
  comps.forEach((c, k) => c.forEach((n) => compOf.set(n, k)));
  const pending = comps.map((c) => new Set(c.flatMap((n) => g[n].map((d) => compOf.get(d)))));
  pending.forEach((s, k) => s.delete(k));
  const done = new Set(), order = [];
  while (done.size < comps.length) {
    const ready = comps.map((c, k) => k).filter((k) => !done.has(k) && [...pending[k]].every((d) => done.has(d)));
    const k = ready.sort((a, b) => cmp(comps[a][0], comps[b][0]))[0];
    done.add(k);
    order.push(...comps[k]);
  }
  return order;
}

export function matrixText(m) {
  const L = [`Dependency matrix by ${m.level}: ${m.rows.length} rows, lowest layer first (row uses column; tests ${m.tests ? "included" : "excluded"}).`];
  m.rows.forEach((r, i) => L.push(`  ${String(i + 1).padStart(3)} ${r.label}${r.cycle != null ? `  [cycle ${r.cycle + 1}]` : ""}`));
  L.push(`${m.cycles.length} cycles over value references:`);
  m.cycles.forEach((c, k) => L.push(`  cycle ${k + 1}: ${c.map((i) => m.rows[i].label).join(" ⇄ ")}`));
  const up = m.cells.filter((c) => c.up && !c.cycle).sort((a, b) => b.value - a.value || b.type - a.type);
  L.push(`${up.length} upward dependencies (above the diagonal, outside cycles; they break the layering):`);
  for (const c of up) L.push(`  ${m.rows[c.i].label} → ${m.rows[c.j].label}: ${c.value} value, ${c.type} type-only   (atlas query why ${m.rows[c.i].thing} ${m.rows[c.j].thing})`);
  return L.join("\n");
}

// --- Rendering ---------------------------------------------------------------------------------------
export function answerText(ix, a) {
  if (a.error) return a.error;
  const part = (p) => {
    if (typeof p === "string") return p;
    if (p.hide) return "";
    if (p.code != null) return p.code;
    if (p.node) { const s = p.plain ? ix.nodes.get(p.node)?.label ?? p.node : show(ix, p.node); const t = p.at ? `${ix.nodes.get(p.node)?.label} (${ix.nodes.get(p.node)?.file}:${typeof p.at === "number" ? p.at : ix.nodes.get(p.node)?.line})` : s; return p.pad ? t.slice(0, p.pad).padEnd(p.pad) : t; }
    if (p.thing) return p.label;
    if (p.text) return p.text;
    if (p.ev) { const t = p.ev.line ? `${p.ev.file}:${p.ev.line}` : `import in ${p.ev.file}`; return p.at ? `   (at ${t})` : p.paren ? `(${t})` : t; }
    return "";
  };
  const lines = a.summary ? [a.summary] : [];
  for (const r of a.rows) lines.push("  ".repeat((r.depth ?? 0) + (a.summary ? 1 : 0)) + r.parts.map(part).join("").trimEnd());
  return lines.join("\n");
}

// cite({file, line, end}) -> HTML for one piece of evidence; href(thing) -> link that asks about a thing.
export function answerHtml(ix, a, { cite, href }) {
  if (a.error) return `<div class="qa-error"><p>${esc(a.error.split("\n")[0])}</p>${a.choices?.length ? `<ul>${a.choices.map((c) => `<li><a href="${esc(href(c))}">${esc(c)}</a></li>`).join("")}</ul>` : ""}</div>`;
  const nodeHtml = (p) => {
    const n = ix.nodes.get(p.node);
    if (!n) return esc(p.node);
    const tag = n.service ? "service" : n.kind === "Layer" || n.layer ? "layer" : n.kind === "External" ? "external" : n.kind === "Entry" ? "" : n.kind === "File" ? "" : String(n.kind ?? "").toLowerCase();
    if (n.kind === "Entry") return `<span class="qa-entry">${esc(n.label)}</span> ${cite({ file: n.file, line: n.line })}`;
    const link = `<a class="qa-node" href="${esc(href(p.node))}" title="${esc(n.kind === "External" ? n.module : `${n.file}:${n.line}`)}">${esc(n.label)}</a>`;
    if (p.plain) return link;
    return `${link}${tag ? `<span class="qa-kind">${esc(tag)}</span>` : ""}${n.file ? " " + cite({ file: n.file, line: p.at && typeof p.at === "number" ? p.at : n.line, end: n.end, decl: !(p.at && typeof p.at === "number") }) : ""}`;
  };
  const part = (p) => {
    if (typeof p === "string") return esc(p);
    if (p.code != null) return `<code>${esc(p.code.trim())}</code>`;
    if (p.text && !p.ev) return esc(p.text);
    if (p.node) return nodeHtml(p);
    if (p.thing) return `<a class="qa-thing" href="${esc(href(p.thing))}">${esc(p.label)}</a>`;
    if (p.ev) return p.ev.line ? cite(p.ev, p.label) : cite({ file: p.ev.file, line: 1 }, `import in ${base(p.ev.file)}`);
    if (p.text) return esc(p.text);
    return "";
  };
  const li = (r) => `<li${r.depth ? ` style="--d:${r.depth}"` : ""}>${r.parts.map(part).join("")}${r.detail?.length ? `<details><summary>${r.detail.length} declarations</summary><ul>${r.detail.map(li).join("")}</ul></details>` : ""}</li>`;
  return `${a.summary ? `<p class="qa-sum">${esc(a.summary)}</p>` : ""}${a.rows.length ? `<ul class="qa-rows">${a.rows.map(li).join("")}</ul>` : ""}`;
}

// The CLI line that asks the same question.
export function cliLine(q, params = {}, opts = {}) {
  const sh = (s) => (/^[\w./#:@-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
  const args = q === "map" ? ["--focus", params.focus ?? ""] : (QUESTION[q]?.args ?? []).map((k) => params[k] ?? "");
  const flags = Object.entries(opts).filter(([k, v]) => v && v !== "0" && ["types", "tests", "depth", "limit"].includes(k)).map(([k, v]) => (v === true || v === "1" ? `--${k}` : `--${k} ${v}`));
  return ["atlas query", q, ...args.map(sh), ...flags].join(" ");
}

// --- Things to ask about -----------------------------------------------------------------------------
export function catalog(ix) {
  const out = [];
  const mods = {};
  for (const [f, r] of Object.entries(ix.files)) { (mods[r.module] ??= { files: 0, test: true }).files++; if (!r.test) mods[r.module].test = false; }
  for (const [m, x] of Object.entries(mods)) out.push({ q: `module:${m}`, label: m, kind: "module", sub: `${x.files} files`, test: x.test });
  if (ix.components) { const cs = {}; for (const c of Object.values(ix.components)) cs[c] = (cs[c] ?? 0) + 1; for (const [c, n] of Object.entries(cs)) out.push({ q: `component:${c}`, label: c, kind: "component", sub: `${n} files` }); }
  for (const [f, r] of Object.entries(ix.files)) out.push({ q: `file:${f}`, label: f, kind: "file", sub: r.module, test: !!r.test });
  for (const n of ix.nodes.values()) {
    if (n.kind === "Entry" || n.kind === "File") continue;
    if (n.label === "(top-level)") continue;
    out.push({ q: n.id, label: n.label ?? n.id, kind: n.service ? "service" : n.kind === "Layer" ? "layer" : n.kind === "External" ? "external" : String(n.kind).toLowerCase(), sub: n.kind === "External" ? n.module : `${n.file}:${n.line}`, test: !!n.test, service: !!n.service || n.kind === "External", uses: (ix.inn.get(n.id) ?? []).length });
  }
  return out;
}

// --- The site's data file ----------------------------------------------------------------------------
export function packFacts({ graph, units, files, fileEdges, components, moduleOrder }) {
  const fl = Object.keys(files), fi = new Map(fl.map((f, i) => [f, i]));
  const ids = Object.keys(graph?.decls ?? {}), di = new Map(ids.map((d, i) => [d, i]));
  return {
    v: 1, moduleOrder, units,
    files: fl.map((f) => { const r = files[f]; return [f, r.module, r.test ? 1 : 0, r.loc, (r.defs ?? []).map((d) => [d.name, d.start])]; }),
    decls: ids.map((id) => { const d = graph.decls[id]; return [fi.get(d.file), d.name, d.kind, d.start, d.end]; }),
    refs: (graph?.refs ?? []).map((r) => [di.get(r.from), di.get(r.to), r.kind === "type" ? 1 : 0, r.count ?? 1, r.line]),
    edges: fileEdges.map((e) => [fi.get(e.from), fi.get(e.to), e.typeOnly ? 1 : 0, e.weight, e.names]),
    components: components ? fl.map((f) => components[f] ?? null) : null,
  };
}
export function unpackFacts(p) {
  const fl = p.files.map((x) => x[0]);
  const files = Object.fromEntries(p.files.map(([f, module, test, loc, defs]) => [f, { module, test: !!test, loc, defs: defs.map(([name, start]) => ({ name, start })) }]));
  const decls = {}, ids = [];
  for (const [fi, name, kind, start, end] of p.decls) { const id = `${fl[fi]}#${name}`; ids.push(id); decls[id] = { file: fl[fi], name, kind, start, end }; }
  const refs = p.refs.map(([a, b, t, count, line]) => ({ from: ids[a], to: ids[b], kind: t ? "type" : "value", count, line }));
  const fileEdges = p.edges.map(([a, b, t, weight, names]) => ({ from: fl[a], to: fl[b], typeOnly: !!t || undefined, weight, names }));
  const components = p.components ? Object.fromEntries(fl.map((f, i) => [f, p.components[i]]).filter(([, c]) => c)) : null;
  return { graph: { decls, refs }, units: p.units, files, fileEdges, components, moduleOrder: p.moduleOrder };
}
