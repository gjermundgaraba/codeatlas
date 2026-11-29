// `atlas flow <entry> [--to <thing>]`: a walkthrough skeleton derived from facts/calls.json.
//
// Starts at an entry point (facts/units.json entries, matched by label, kind or file:line) or any
// declaration, follows in-repo calls in source order, resolves `svc.member` calls on services to the layer
// code that implements them, and stops at stores (SQL tables, store clients), external systems, the --to
// target, or a boundary static tracing cannot cross:
//   queue      a table this flow writes and code under another entry point reads (two workers, one table)
//   callback   in-repo code handed to an outside client, which calls it later (`chat.onMessage(handler)`)
//   dynamic    a call through an in-repo interface, whose implementation is chosen at runtime
//   unresolved a service member no layer in the repository implements
// Each step gets path, lines and expect strings read from the code at the atlas commit, so `atlas check`
// verifies them; label, text, out, title, background, intuition and quiz are left for the writer.
import path from "node:path";
import * as Effect from "effect/Effect";
import { exists, loadLines, readJSON, readText, writeJSON, type Atlas } from "./io.ts";
import { AtlasError, fail } from "./util.ts";
import type { Calls, Cond, Entry, Files, Scope, Site, Units } from "./facts.ts";

interface Reader { e: Entry; at: string }
interface Stop { kind: string; site: Site; system?: string; note?: string; tables?: { writes: string[]; reads: string[] }; table?: string; readers?: Reader[] }
interface Via {
  kind: string; site?: Site; entry?: Entry; named?: string; service?: string; member?: string; layer?: string;
  alternatives?: string[]; system?: string; registered?: Site[]; iface?: string; candidates?: number; table?: string; readAt?: string; others?: string[];
}
interface TraceNode {
  scope: string; file: string; start: number; end: number; via: Via | undefined; depth: number; kids: TraceNode[]; stops: Stop[]; keys: Site[]; hit: boolean;
  seen?: string[]; deeper?: boolean; parent?: TraceNode; from?: Site; entry?: Entry; crossed?: boolean; through?: string[];
}
interface Start { scope: string; entry?: Entry; range?: Span; named?: string }
type Span = [number, number];
interface StepRec { n: TraceNode; branch: boolean; parentStep: StepRec | null; hops: TraceNode[]; json?: Step }
interface Step {
  id: string; label: string; sub: string; path: string; lines: Span[]; expect: string[]; text: string; out?: string;
  boundary?: { kind: string; note: string | undefined }; branches?: Omit<Step, "out">[];
  flow: { scope: string; via: string; when?: string; calls: string[]; stops: string[]; hops?: string[]; alsoCalls?: string[] };
}

const STOP_SERVICE = /sql|client|db|database|redis|queue|storage|cache/i; // external Effect services that are systems
const ERROR_BRANCH = new Set(["handler", "catch"]);

interface FlowOpts { to?: string; via?: string; then?: string; max?: number; depth?: number; cross?: string; noCross?: boolean; id?: string; tree?: boolean }
export type Flow = Effect.Success<ReturnType<typeof flow>>;
export const flow = (atlas: Atlas, entryArg: string, opts: FlowOpts = {}) => Effect.gen(function* () {
  const calls: Calls | null = yield* readJSON(atlas.facts("calls.json"), null);
  if (!calls) return yield* new AtlasError({ message: "no facts/calls.json: call-level facts exist for TypeScript/JavaScript and Python; run `atlas analyze`, or trace this flow by hand with `atlas brief walkthrough`" });
  const units: Units = yield* readJSON(atlas.facts("units.json"), { services: [], layers: [], entries: [] });
  const head = (yield* readText(atlas.facts("head.txt"))).trim();
  const traced = trace(calls, units, yield* readJSON(atlas.facts("files.json"), {}), head, entryArg, opts);
  return traced.skeleton(yield* loadLines(atlas.git, head, traced.files));
});

function trace(calls: Calls, units: Units, files: Files, head: string, entryArg: string, opts: FlowOpts) {
  const { scopes, sites, impls } = calls;
  const maxSteps = opts.max ?? 12, maxDepth = opts.depth ?? 10;

  // --- Indexes -------------------------------------------------------------------------------------
  const byScope = new Map<string, Site[]>(), children = new Map<string, Scope[]>();
  for (const s of sites) (byScope.get(s.scope) ?? byScope.set(s.scope, []).get(s.scope)!).push(s);
  for (const sc of Object.values(scopes)) if (sc.parent) (children.get(sc.parent) ?? children.set(sc.parent, []).get(sc.parent)!).push(sc);
  const scopeOf = (id: string) => scopes[id] ?? (id.endsWith("#(top-level)") ? { id, file: id.split("#")[0], name: "(top-level)", start: 1, end: files[id.split("#")[0]]?.loc ?? 0 } : null);
  // Sites a scope runs itself: its own and those of inline members (callbacks handed to a library call).
  const ownSites = (id: string): Site[] => {
    const out = [...(byScope.get(id) ?? [])];
    for (const c of children.get(id) ?? []) if (c.inline) out.push(...ownSites(c.id));
    return out.sort((a, b) => a.line - b.line);
  };
  const services = new Map(units.services.map((s) => [s.id, s]));
  const layerOf = new Map(units.layers.map((l) => [l.id, l]));
  // Reverse edges, for finding which entry point reaches a scope (queue readers).
  const callers = new Map<string, Site[]>();
  const addCaller = (to: string, s: Site) => (callers.get(to) ?? callers.set(to, []).get(to)!).push(s);
  for (const s of sites) {
    if (s.via === "call") addCaller(s.to!, s);
    if (s.via === "service") for (const t of impls[s.service!]?.[s.member!] ?? []) addCaller(t, s);
    if (s.via === "register") for (const h of s.handlers!) addCaller(h, s);
    if (s.via === "dynamic") for (const t of calls.ifaceImpls?.[s.ifaceKey!]?.[s.member!] ?? []) addCaller(t, s);
  }
  const bound = new Map<string, string[]>();
  for (const s of sites) if (s.via === "register" && s.bind) (bound.get(s.bind) ?? bound.set(s.bind, []).get(s.bind)!).push(...s.handlers!);
  for (const s of sites) if (s.via === "external" && s.bind) for (const h of bound.get(s.bind) ?? []) addCaller(h, s);
  const enclosing = (id: string) => { const out: string[] = []; for (let p = scopes[id]; p; p = scopes[p.parent!]) out.push(p.id); return out; };
  const entryScope = new Map<string, Entry[]>();
  for (const e of calls.entries) for (const id of [e.unit]) (entryScope.get(id) ?? entryScope.set(id, []).get(id)!).push(e);
  const entriesReaching = (id: string) => {
    const seen = new Set([id]), q = [id], found: Entry[] = [];
    while (q.length && seen.size < 3000) {
      const cur = q.shift()!;
      for (const up of enclosing(cur)) for (const e of entryScope.get(up) ?? []) if (!found.includes(e)) found.push(e);
      for (const up of [...enclosing(cur), cur]) for (const s of callers.get(up) ?? []) if (!seen.has(s.scope)) { seen.add(s.scope); q.push(s.scope); }
    }
    return found;
  };

  const registrationsByBinding = new Map<string, Site[]>();
  for (const s of sites) if (s.via === "register" && s.bind) (registrationsByBinding.get(s.bind) ?? registrationsByBinding.set(s.bind, []).get(s.bind)!).push(s);
  // --- What the user named -------------------------------------------------------------------------
  const start = resolveStart(calls, entryArg);
  const target = opts.to ? resolveTarget(calls, units, opts.to) : null;
  // --via a,b: declarations the flow should pass through where static tracing finds several ways on.
  const viaScopes = new Set((opts.via ?? "").split(",").map((v) => v.trim()).filter(Boolean).flatMap((v) => { const xs = findScopes(calls, v); if (!xs.length) fail(`--via "${v}" matches no declaration`); return xs; }));
  // Where a site can go next, and which scopes can reach a --via declaration (reverse calls, enclosing scopes).
  const followTargets = (s: Site): string[] => s.via === "call" ? [s.to!] : s.via === "service" ? impls[s.service!]?.[s.member!] ?? []
    : s.via === "dynamic" ? calls.ifaceImpls?.[s.ifaceKey!]?.[s.member!] ?? []
    : s.via === "external" && s.bind ? (registrationsByBinding.get(s.bind) ?? []).flatMap((r) => r.handlers!) : [];
  // leadsToVia: scope -> how many --via declarations it can reach; the trace takes the call that reaches most first.
  const leadsToVia = new Map<string, number>();
  for (const v of viaScopes) {
    const seen = new Set([v]), q = [v];
    while (q.length && seen.size < 20000) {
      const cur = q.shift()!;
      for (const up of [...enclosing(cur), ...(callers.get(cur) ?? []).map((x) => x.scope)]) if (!seen.has(up)) { seen.add(up); q.push(up); }
    }
    for (const x of seen) leadsToVia.set(x, (leadsToVia.get(x) ?? 0) + 1);
  }
  const throughVia = (n: TraceNode) => { for (let p: TraceNode | undefined = n; p; p = p.parent) if (viaScopes.has(p.scope)) return true; return false; };

  // --- Trace -----------------------------------------------------------------------------------------
  const visited = new Set<string>();
  let budget = 0;
  const isHit = (scopeId: string) => !!target && (target.scopes.has(scopeId) || enclosing(scopeId).some((x) => target.scopes.has(x)));
  const visit = (scopeId: string, via: Via | undefined, depth: number, range?: Span): TraceNode => {
    const sc = scopeOf(scopeId);
    const node: TraceNode = { scope: scopeId, file: sc?.file!, start: sc?.start!, end: sc?.end!, via, depth, kids: [], stops: [], keys: [], hit: isHit(scopeId) };
    visited.add(scopeId);
    if (node.hit || !sc || budget-- <= 0) return node;
    const follow = (to: string, s: Site, how: Via) => {
      if (visited.has(to)) { node.seen = [...new Set([...(node.seen ?? []), to])]; return; }
      if (depth >= maxDepth) { node.deeper = true; return; }
      const k = visit(to, { ...how, site: s }, depth + 1);
      k.parent = node;
      node.kids.push(k);
      k.from = s;
    };
    // Calls that lead to a --via declaration are followed first, so that path claims the scopes it shares with
    // others; children are put back in source order afterwards.
    const own = ownSites(scopeId);
    const pref = (s: Site) => Math.max(0, ...followTargets(s).map((t) => leadsToVia.get(t) ?? 0));
    for (const s of [...own].sort((a, b) => pref(b) - pref(a))) {
      if (range && (s.line < range[0] || s.line > range[1])) continue;
      if (target?.sites?.(s)) { node.stops.push({ kind: "target", site: s }); node.hit = true; continue; }
      if (s.via === "call") { if (!enclosing(scopeId).includes(s.to!)) follow(s.to!, s, { kind: "call" }); }
      else if (s.via === "service") {
        if (s.service!.startsWith("external:")) { if (STOP_SERVICE.test(s.service!)) node.stops.push({ kind: /sql|db|database/i.test(s.service!) ? "store" : "external", system: s.service!.slice(9), site: s }); continue; }
        const im = (impls[s.service!]?.[s.member!] ?? []).filter((x) => scopes[x]);
        if (im.length) { for (const t of im) follow(t, s, { kind: "service", service: s.service!, member: s.member!, layer: layerAbove(t), alternatives: im.length > 1 ? im : undefined }); }
        else {
          const svc = services.get(s.service!);
          const providers = [...(svc?.providedBy ?? []), ...(svc?.providedInline ?? [])];
          node.stops.push({ kind: "unresolved", site: s, note: `\`${s.text}\` calls ${shortId(s.service!)}.${s.member}; ${providers.length ? `it is provided by ${providers.map(shortId).join(", ")}, but no member named ${s.member} was found there (built dynamically, or by a library)` : "no layer in the repository provides it"}` });
        }
      } else if (s.via === "sql") node.stops.push({ kind: "store", system: s.system, tables: { writes: s.writes!, reads: s.reads! }, site: s });
      else if (s.via === "external") {
        node.stops.push({ kind: s.store ? "store" : "external", system: s.system, site: s });
        // A call into a client that the code gave handlers to may come back into those handlers.
        const regs = (s.bind && registrationsByBinding.get(s.bind)) || [];
        const hs = [...new Set(regs.flatMap((r) => r.handlers!))].filter((h) => !enclosing(scopeId).includes(h));
        if (hs.length) {
          node.stops.push({ kind: "callback", system: s.system, site: s, note: `\`${s.text}\` hands control to ${s.system}, which calls back the handlers registered on the same client: ${regs.slice(0, 4).map((r) => `\`${r.text}\` → ${shortId(r.handlers![0])} (${r.file}:${r.line})`).join(", ")}${regs.length > 4 ? ", …" : ""}; which one runs depends on the input` });
          for (const h of hs) follow(h, { ...s, cond: { kind: "callback", test: s.text, line: s.line } }, { kind: "callback", system: s.system!, registered: regs.filter((r) => r.handlers!.includes(h)) });
        }
      } else if (s.via === "dynamic") {
        // The objects typed with that interface are candidates; which one receives the call is decided at runtime.
        const cand = (calls.ifaceImpls?.[s.ifaceKey!]?.[s.member!] ?? []).filter((x) => scopes[x]);
        node.stops.push({ kind: "dynamic", site: s, note: `\`${s.text}\` calls ${s.iface}.${s.member} (declared at ${s.decl}) on an object passed in at runtime${cand.length ? `; ${cand.length === 1 ? "the one object" : `${cand.length} objects`} written against ${s.iface}: ${cand.slice(0, 4).map(shortId).join(", ")}${cand.length === 1 ? " is followed" : ", followed only when named with --via"}` : "; no object in the repository is typed with it"}` });
        // One candidate is followed; of several, only those that lead to a --via declaration.
        const go = cand.length === 1 ? cand : cand.filter((t) => leadsToVia.has(t));
        for (const t of go) follow(t, cand.length > 1 ? { ...s, cond: { kind: "dynamic", test: s.text, line: s.line } } : s, { kind: "dynamic", iface: s.iface!, member: s.member!, candidates: cand.length });
      } else if (s.via === "register") node.stops.push({ kind: "register", system: s.system, site: s, note: `\`${s.text}\` hands ${s.handlers!.map(shortId).join(", ")} to ${s.system}, which calls it later` });
    }
    node.kids.sort((a, b) => a.from!.line - b.from!.line);
    return node;
  };
  const layerAbove = (id: string) => enclosing(id).find((x) => layerOf.has(x));
  const walkNodes = (n: TraceNode, f: (n: TraceNode) => void): void => { f(n); n.kids.forEach((k) => walkNodes(k, f)); };
  const trace = (scope: string, via: Via, range: Span | undefined, entry: Entry | undefined) => { budget = 800; const r = visit(scope, via, 0, range); r.entry = entry; return r; };

  // Queues: a table this flow writes that code under another entry point reads (not a migration).
  const prefix = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i).lastIndexOf("/"); };
  const annotateQueues = (root: TraceNode) => walkNodes(root, (n) => {
    for (const st of [...n.stops]) {
      if (st.kind !== "store" || !st.tables?.writes.length) continue;
      for (const t of st.tables.writes) {
        const readers = sites.filter((s) => s.via === "sql" && s.from === t && !visited.has(s.scope) && !/migrat/i.test(s.scope))
          .flatMap((s) => entriesReaching(s.scope).filter((e) => e.unit !== root.scope && ["worker", "process", "background"].includes(e.kind)).map((e) => ({ e, at: `${s.file}:${s.line}` })))
          .filter((r, i, a) => a.findIndex((x) => x.e.unit === r.e.unit) === i)
          .sort((x, y) => (leadsToVia.get(y.e.unit) ?? 0) - (leadsToVia.get(x.e.unit) ?? 0) || prefix(root.file ?? "", y.e.file) - prefix(root.file ?? "", x.e.file) || +(x.e.kind === "background") - +(y.e.kind === "background"));
        if (readers.length) n.stops.push({ kind: "queue", table: t, site: st.site, readers, note: `writes table \`${t}\`, which ${readers.slice(0, 3).map((r) => `${r.e.kind} ${r.e.label} (reads at ${r.at})`).join(", ")} picks up later; static tracing cannot follow the row, so the flow continues at the reader` });
      }
    }
  });
  const reached = (n: TraceNode): boolean => n.hit || n.kids.some(reached);
  // Each hop is an entry the user named (the first, then every --then); each may cross queues into further segments.
  const segments: TraceNode[] = [], lastHop: TraceNode[] = [];
  const crossed = new Set<string>();
  const hops: Start[] = [start, ...(opts.then ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => ({ ...resolveStart(calls, x), named: x }))];
  hops.forEach((h, hi) => {
  const isLast = hi === hops.length - 1;
  visited.clear();
  const root = trace(h.scope, hi ? { kind: "then", entry: h.entry, named: h.named } : { kind: "entry", entry: h.entry }, h.range, h.entry);
  annotateQueues(root);
  const first = segments.length;
  segments.push(root);
  // Cross queues to the worker that reads them. With --to, try each queue and reader and take the first whose
  // trace reaches the target; without it, take the first queue the flow writes, at most --cross times.
  // With --via, crossings go only to readers that lead to a --via declaration (on every hop); without it, the last
  // hop crosses (toward --to when given) and earlier hops stop at their queues.
  const guided = viaScopes.size > 0 && !(isLast && target);
  // --cross N applies to the last hop; --cross a,b,c gives each hop its own count.
  const perHop = (opts.cross ?? "").split(",");
  const given = perHop.length > 1 ? perHop[hi] : isLast ? perHop[0] : "";
  const crossings = given !== "" && given !== undefined ? +given : isLast ? (target || guided ? 4 : hops.length > 1 ? 0 : 2) : 0;
  for (let i = 0; !opts.noCross && i < crossings; i++) {
    const seg = segments.at(-1)!;
    if (isLast && target && reached(seg)) break;
    const queues: { n: TraceNode; st: Stop }[] = [];
    walkNodes(seg, (n) => { for (const st of n.stops) if (st.kind === "queue" && !crossed.has(st.table!)) queues.push({ n, st }); });
    queues.sort((a, b) => +throughVia(b.n) - +throughVia(a.n));
    const tries = queues.flatMap((q) => q.st.readers!.filter((r) => !guided || leadsToVia.has(r.e.unit)).map((r) => ({ q, r }))).slice(0, isLast && target ? 8 : 1);
    let pick: { q: (typeof queues)[number]; tr: TraceNode; snapshot: Set<string> } | null = null;
    for (const { q, r } of tries) {
      const snapshot = new Set(visited);
      const tr = trace(r.e.unit, { kind: "queue", table: q.st.table, entry: r.e, site: q.st.site, readAt: r.at, others: q.st.readers!.filter((x) => x !== r).map((x) => `${x.e.kind} ${x.e.label}`) }, [r.e.line, r.e.end!], r.e);
      const want = isLast && target;
      if (!want || reached(tr) || !pick) { pick = { q, tr, snapshot }; if (!want || reached(tr)) break; }
      else { visited.clear(); for (const v of snapshot) visited.add(v); }
    }
    if (!pick) break;
    crossed.add(pick.q.st.table!);
    pick.q.n.crossed = true;
    annotateQueues(pick.tr);
    segments.push(pick.tr);
    if (target && !reached(pick.tr) && i === crossings - 1) break;
  }
  if (isLast) for (let i = first; i < segments.length; i++) lastHop.push(segments[i]);
  });

  // --- Prune to the hops that matter ----------------------------------------------------------------
  const matters = (st: Stop) => st.kind !== "external" || !opts.to;
  const leafWorthShowing = (n: TraceNode) => n.depth === 1 && !n.kids.length && n.via?.kind === "call" && !n.via.site!.ref && /^[a-z]/.test(shortId(n.scope).split(".").pop()!);
  const keep = (n: TraceNode, segRoot: TraceNode): boolean => {
    n.kids = n.kids.filter((k) => keep(k, segRoot));
    if (n === segRoot || viaScopes.has(n.scope)) return true;
    if (target && lastHop.includes(segRoot)) return n.hit || n.crossed || n.kids.length > 0;
    return n.hit || n.crossed || n.kids.length > 0 || n.stops.some(matters) || leafWorthShowing(n);
  };
  segments.forEach((s) => keep(s, s));
  if (target && !lastHop.some(reached)) fail(`no traced path from ${entryArg} reaches ${opts.to} (calls, services, callbacks${opts.noCross ? "" : " and queues"}; try a larger --depth, or \`atlas query path\`)`);
  if (target) { const last = segments.indexOf(lastHop.find(reached)!); segments.splice(last + 1); }
  walkNodes({ kids: segments } as TraceNode, (n) => { if (n.scope) n.keys = [...n.kids.map((k) => k.from), ...n.stops.map((s) => s.site)].filter((s): s is Site => !!s).sort((a, b) => a.line - b.line).filter((s, i, a) => a.findIndex((x) => x.line === s.line && x.text === s.text) === i); });

  // --- Choose the steps: segment starts and the target first, then shallow hops before deep ones -----
  const BOUND = new Set(["queue", "callback", "dynamic", "unresolved", "handoff"]);
  const cands: TraceNode[] = [];
  segments.forEach((s) => walkNodes(s, (n) => cands.push(n)));
  // Hops on the way to the target or a crossed queue form the spine; everything else ranks behind it.
  const spine = new Set<TraceNode>();
  for (const seg of segments) {
    const ends: TraceNode[] = [];
    walkNodes(seg, (n) => { if (n.hit || n.crossed || viaScopes.has(n.scope)) ends.push(n); });
    const preferred = ends.filter(throughVia);
    for (const n of preferred.length ? preferred : ends) for (let p: TraceNode | undefined = n; p; p = p.parent) spine.add(p);
  }
  const score = (n: TraceNode) => {
    if (segments.includes(n)) return -100;
    if ((n.hit || n.crossed) && spine.has(n)) return -50;
    if (viaScopes.has(n.scope) && spine.has(n)) return -48;
    if (spine.has(n)) return (n.stops.some((x) => BOUND.has(x.kind)) ? -45 : -40) + n.depth;
    const c = n.via?.site?.cond?.kind;
    return n.depth * 2 + (c ? (ERROR_BRANCH.has(c) ? 3 : 1) : 0) - (n.stops.some((s) => BOUND.has(s.kind) || s.kind === "store") ? 1 : 0);
  };
  const chosen = new Set<TraceNode>(), shown = new Set<string>();
  for (const [n] of cands.map((n, i) => [n, i] as const).sort((a, b) => score(a[0]) - score(b[0]) || a[1] - b[1])) {
    if (chosen.size < Math.max(3, maxSteps) && !shown.has(n.scope)) { chosen.add(n); shown.add(n.scope); }
  }
  const below = (n: TraceNode): boolean => n.kids.some((k) => chosen.has(k) || below(k));
  // Error paths, and conditional hops that lead nowhere further, become side branches of the step before.
  const all: StepRec[] = [];
  const emit = (n: TraceNode, parentStep: StepRec | null, branchRec: StepRec | null, through: string[]): void => {
    if (!chosen.has(n)) { n.kids.forEach((k) => emit(k, parentStep, branchRec, [...through, n.scope])); return; }
    n.through = through;
    if (branchRec) { branchRec.hops.push(n); n.kids.forEach((k) => emit(k, parentStep, branchRec, [])); return; }
    const c = n.via?.site?.cond?.kind;
    const branch = !!parentStep && !!c && (ERROR_BRANCH.has(c) || !below(n));
    const rec: StepRec = { n, branch, parentStep, hops: [] };
    all.push(rec);
    n.kids.forEach((k) => emit(k, branch ? parentStep : rec, branch ? rec : null, []));
  };
  for (const s of segments) emit(s, null, null, []);
  const omitted = cands.filter((n) => !chosen.has(n) && n.stops.some((s) => BOUND.has(s.kind) || s.kind === "store")).slice(0, 15)
    .map((n) => ({ scope: n.scope, at: `${n.file}:${n.start}`, why: `not in the skeleton (--max ${maxSteps}): ${n.stops.filter((s) => s.kind !== "target").map((s) => s.kind).filter((k, i, a) => a.indexOf(k) === i).join(", ")}` }));

  const skeleton = (read: (f: string) => string[] | null) => {
  // --- Walkthrough JSON -----------------------------------------------------------------------------
  const ids = new Set<string>();
  const idFor = (scope: string) => {
    let base = scope.split("#")[1].split(".").pop()!.replace(/@\d+$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replace(/^-|-$/g, "") || "step";
    let id = base, i = 2;
    while (ids.has(id)) id = `${base}-${i++}`;
    ids.add(id);
    return id;
  };
  const node = (r: StepRec): Step => {
    const n = r.n;
    const L = read(n.file) ?? [];
    const ent = n.entry;
    const entrySpan: Span[] = ent ? [[ent.line, Math.min(ent.end!, ent.line + 2)]] : [];
    // A short scope is shown whole; a long one shows its first line and the lines of its key calls.
    const whole = !ent && n.end - n.start <= 24 && n.keys.length < 3;
    const spans: Span[] = [...entrySpan, ...(entrySpan.length ? [] : whole ? [[n.start, n.end] as Span] : [[n.start, n.start] as Span]), ...n.keys.filter((s) => s.file === n.file).slice(0, 5).map((s): Span => [s.line, Math.min(s.end ?? s.line, s.line + 6)])];
    const lines = merge(spans, 3);
    const expect: string[] = [];
    for (const s of [...(ent ? [{ line: ent.line, text: ent.label.split("(")[0].split(" ")[0] }] : []), ...n.keys]) {
      const x = expectFor(s, L, lines);
      if (x && !expect.includes(x)) expect.push(x);
      if (expect.length >= 3) break;
    }
    if (!expect.length) { const t = (L[lines[0][0] - 1] ?? "").trim().slice(0, 40); if (t) expect.push(t); }
    const bound = n.via?.kind === "then"
      ? { kind: "handoff", note: `nothing traced reaches ${n.via.named} from the step before; it was named with --then, so explain what hands control over here (another process, a scheduler, a person, an outside system)` }
      : n.via?.kind === "queue"
      ? { kind: "queue", note: `picks up rows of table \`${n.via.table}\` written at ${n.via.site!.file}:${n.via.site!.line}, reading them at ${n.via.readAt}; nothing in the code calls this from the step before${n.via.others!.length ? `, and other readers exist (${n.via.others!.slice(0, 3).join(", ")})` : ""}` }
      : n.stops.find((s) => BOUND.has(s.kind));
    const sc = scopeOf(n.scope);
    const out: Step = {
      id: idFor(n.scope),
      label: "",
      sub: `${path.posix.basename(n.file)} · ${sc?.name ?? n.scope}`,
      path: n.file,
      lines,
      expect,
      text: "",
      ...(r.branch ? {} : { out: "" }),
      ...(bound ? { boundary: { kind: bound.kind, note: bound.note } } : {}),
      flow: {
        scope: n.scope,
        via: describeVia(n.via, n.through),
        ...(n.via?.site?.cond ? { when: condText(n.via.site.cond) } : {}),
        calls: n.keys.map((s) => `${s.file}:${s.line} ${s.text}`),
        stops: n.stops.filter((s) => s.kind !== "target").map((s) => stopText(s)),
        ...(r.hops.length ? { hops: r.hops.map((h) => `${h.scope} (${h.file}:${h.start})`) } : {}),
        ...(n.seen ? { alsoCalls: n.seen.map(shortId) } : {}),
      },
    };
    return out;
  };
  const steps: Step[] = [];
  for (const r of all) {
    const j = node(r);
    r.json = j;
    if (r.branch && r.parentStep?.json) (r.parentStep.json.branches ??= []).push(stripOut(j));
    else steps.push(j);
  }
  const boundaries = all.filter((r) => r.json!.boundary).map((r) => ({ step: r.json!.id, ...r.json!.boundary!, at: r.json!.path + ":" + r.json!.lines[0][0] }));
  const id = opts.id ?? slug(start.entry?.label ?? start.scope.split("#")[1]);
  const wt = {
    label: "",
    title: "",
    sub: "",
    background: [],
    intuition: [],
    omits: "",
    default: steps[0]?.id,
    steps,
    quiz: [],
    flow: {
      generated: `atlas flow ${JSON.stringify(entryArg)}${opts.to ? ` --to ${JSON.stringify(opts.to)}` : ""}${opts.via ? ` --via ${JSON.stringify(opts.via)}` : ""}${opts.then ? ` --then ${JSON.stringify(opts.then)}` : ""} at ${head.slice(0, 8)}`,
      entry: start.entry ? `${start.entry.kind} ${start.entry.label} (${start.entry.file}:${start.entry.line})` : start.scope,
      ...(target ? { to: opts.to, reached: true } : {}),
      boundaries,
      omitted,
      note: "Derived from facts/calls.json. Fill in every empty label, text and out, the title, sub, background, intuition, omits and quiz; explain each step with a boundary. Keep path, lines and expect unless the code says otherwise; drop the flow fields when done if you like.",
    },
  };
  return { id, walkthrough: wt, tree: segments, boundaries, omitted, text: render(segments, start, boundaries, omitted, all, steps, opts.tree) };
  };
  return { files: [...new Set(all.map((r) => r.n.file))], skeleton };
}

// --- Resolution --------------------------------------------------------------------------------------
function resolveStart(calls: Calls, q: string): Start {
  const es = calls.entries;
  const low = q.toLowerCase();
  const pick = (xs: Entry[]) => {
    if (xs.length === 1) return xs[0];
    if (xs.length > 1) fail(`"${q}" matches several entry points; use one of:\n  ${xs.map((e) => `${e.file}:${e.line}  (${e.kind} ${e.label})`).join("\n  ")}`);
    return null;
  };
  const fl = q.match(/^(.+):(\d+)$/);
  if (fl) {
    const inFile = (f: string) => f === fl[1] || f.endsWith("/" + fl[1]), at = +fl[2];
    const scopes = Object.values(calls.scopes).filter((s) => inFile(s.file));
    const files = [...new Set([...es.filter((e) => inFile(e.file)).map((e) => e.file), ...scopes.map((s) => s.file)])];
    if (files.length > 1) fail(`"${fl[1]}" matches several files; use one of:\n  ${files.join("\n  ")}`);
    const inner = [
      ...es.filter((e) => inFile(e.file) && e.line <= at && at <= e.end!).map((e) => ({ size: e.end! - e.line, hit: { scope: e.unit, entry: e, range: [e.line, e.end!] } as Start })),
      ...scopes.filter((s) => s.start <= at && at <= s.end).map((s) => ({ size: s.end - s.start, hit: { scope: s.id } as Start })),
    ].sort((a, b) => a.size - b.size || +!!b.hit.entry - +!!a.hit.entry)[0];
    if (inner) return inner.hit;
  }
  let e = pick(es.filter((e) => e.label.toLowerCase() === low || `${e.kind} ${e.label}`.toLowerCase() === low));
  e ??= pick(es.filter((e) => e.label.toLowerCase().includes(low) || e.unit.split("#")[1] === q));
  if (e) return { scope: e.unit, entry: e, range: [e.line, e.end!] };
  const sc = findScopes(calls, q);
  if (sc.length === 1) return { scope: sc[0] };
  if (sc.length > 1) fail(`"${q}" is ambiguous; use one of:\n  ${sc.slice(0, 20).join("\n  ")}`);
  fail(`no entry point or declaration matches "${q}"; see \`atlas query entries\``);
}
function findScopes(calls: Calls, q: string) {
  if (calls.scopes[q]) return [q];
  const all = Object.values(calls.scopes);
  let xs = all.filter((s) => s.name === q);
  if (!xs.length) xs = all.filter((s) => s.name.split(".").pop() === q);
  if (!xs.length) xs = all.filter((s) => !s.parent && (s.file === q || s.file.endsWith("/" + q)));
  return xs.map((s) => s.id);
}
function resolveTarget(calls: Calls, units: Units, q: string) {
  const ext = units.externals?.find((x) => x.name === q || x.name.split(".").pop() === q);
  const scopesHit = new Set(findScopes(calls, q));
  const svc = units.services?.find((s) => s.name === q || s.id === q);
  if (svc) for (const ims of Object.values(calls.impls[svc.id] ?? {})) for (const i of ims) scopesHit.add(i);
  const table = q.replace(/^table:/, "");
  const call = (s: Site) => s.via !== "call" && (s.text === q || String(s.text).endsWith("." + q));
  const sitePred = (s: Site) => call(s) || (ext && (s.service === `external:${ext.name}` || s.system === ext.name)) || (s.via === "sql" && (s.writes!.includes(table) || s.reads!.includes(table))) || (s.via === "external" && s.system === q) || (svc && s.service === svc.id);
  if (!scopesHit.size && !ext && !svc && !calls.sites.some((s) => s.via === "sql" && (s.writes!.includes(table) || s.reads!.includes(table))) && !calls.sites.some((s) => s.system === q || call(s))) fail(`--to "${q}" matches no declaration, service, external system or table`);
  return { scopes: scopesHit, sites: sitePred };
}

// --- Helpers -------------------------------------------------------------------------------------------
const shortId = (id: string) => (id.startsWith("external:") ? id.slice(9) : id.split("#")[1] ?? id);
const slug = (s: string) => s.toLowerCase().replace(/\(.*$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "flow";
const stripOut = ({ out, ...rest }: Step) => rest;
function merge(spans: Span[], gap: number) {
  const s = spans.filter(([a]) => a > 0).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of s) { const last = out.at(-1); if (last && a <= last[1] + gap) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  return out.slice(0, 4);
}
// An exact substring of the step's lines that names what the site does.
function expectFor(s: { line: number; text?: string; keyword?: string }, L: string[], ranges: Span[]) {
  if (!ranges.some(([a, b]) => s.line >= a && s.line <= b)) return null;
  const line = L[s.line - 1] ?? "";
  const name = String(s.text ?? "").split(/[(\s]/)[0];
  const last = name.split(".").pop();
  for (const c of [name + "(", name, "." + last + "(", "." + last, last + "(", s.keyword, last]) if (c && c.length > 2 && line.includes(c)) return c;
  const t = line.trim();
  return t.length > 3 ? t.slice(0, 50) : null;
}
function condText(c: Cond) {
  if (c.kind === "handler") return `in an error handler (${c.test}, line ${c.line})`;
  if (c.kind === "catch") return `in a catch block (line ${c.line})`;
  if (c.kind === "dynamic") return `if ${c.test} dispatches here (line ${c.line})`;
  if (c.kind === "callback") return `when ${c.test} calls it back (line ${c.line})`;
  if (c.kind === "case") return `in case ${c.test} (line ${c.line})`;
  if (c.kind === "else") return `when not ${c.test} (line ${c.line})`;
  if (c.kind === "||" || c.kind === "??") return `when ${c.test} is falsy (line ${c.line})`;
  return `when ${c.test} (line ${c.line})`;
}
function describeVia(v: Via | undefined, through: string[] | undefined) {
  const thr = through?.length ? `, through ${through.map(shortId).join(" → ")}` : "";
  if (!v) return "";
  if (v.kind === "entry") return v.entry ? `entry point: ${v.entry!.kind} ${v.entry!.label}` : "start";
  if (v.kind === "service") return `\`${v.site!.text}\` on service ${shortId(v.service!)}, implemented by ${v.layer ? `layer ${shortId(v.layer)}` : "this code"}${v.alternatives ? ` (one of ${v.alternatives.length} implementations)` : ""} (${v.site!.file}:${v.site!.line})${thr}`;
  if (v.kind === "callback") return `called back by ${v.system} from \`${v.site!.text}\` (${v.site!.file}:${v.site!.line}), registered by ${v.registered!.map((r) => `\`${r.text}\` at ${r.file}:${r.line}`).join(", ")}${thr}`;
  if (v.kind === "dynamic") return `\`${v.site!.text}\` through interface ${v.iface}, ${v.candidates === 1 ? "whose only implementation in the repository is this" : `one of ${v.candidates} candidate implementations`} (${v.site!.file}:${v.site!.line})${thr}`;
  if (v.kind === "then") return `named with --then: ${v.entry ? `${v.entry!.kind} ${v.entry!.label}` : v.named}`;
  if (v.kind === "queue") return `entry point ${v.entry!.kind} ${v.entry!.label}, which reads table \`${v.table}\` (${v.readAt})`;
  return `called at ${v.site!.file}:${v.site!.line}${thr}`;
}
function stopText(s: Stop) {
  const at = s.site ? `${s.site.file}:${s.site.line}` : "";
  if (s.kind === "store") return s.tables ? `store: ${s.tables.writes.length ? `writes ${s.tables.writes.join(", ")}` : ""}${s.tables.writes.length && s.tables.reads.length ? ", " : ""}${s.tables.reads.length ? `reads ${s.tables.reads.join(", ")}` : ""} (${at})` : `store: ${s.system} \`${s.site.text}\` (${at})`;
  if (s.kind === "external") return `external: ${s.system} \`${s.site.text}\` (${at})`;
  return `${s.kind}: ${s.note} (${at})`;
}
function render(segments: TraceNode[], start: Start, boundaries: { step: string; kind: string; note: string | undefined }[], omitted: { scope: string; at: string; why: string }[], all: StepRec[], steps: Step[], tree: unknown) {
  const out = [`Flow from ${start.entry ? `${start.entry.kind} ${start.entry.label} (${start.entry.file}:${start.entry.line})` : start.scope}`];
  const walk = (n: TraceNode, ind: string): void => {
    const v = n.via?.kind === "service" ? `  [${shortId(n.via.service!)}.${n.via.member} → ${n.via.layer ? shortId(n.via.layer) : "impl"}]` : n.via?.kind === "callback" ? `  [callback from ${n.via.system}]` : n.via?.kind === "queue" ? `  [reads table ${n.via.table}]` : "";
    const c = n.via?.site?.cond ? `  (${condText(n.via.site.cond)})` : "";
    out.push(`${ind}${shortId(n.scope)}  ${n.file}:${n.start}${v}${c}${n.hit ? "  ← target" : ""}`);
    for (const s of n.stops) if (s.kind !== "target") out.push(`${ind}  ■ ${stopText(s)}`);
    n.kids.forEach((k) => walk(k, ind + "  "));
  };
  if (tree) segments.forEach((r, i) => { if (i) out.push(r.via!.kind === "then" ? `  ⇣ then: ${r.via!.named}` : `  ⇣ queue: ${r.via!.entry!.kind} ${r.via!.entry!.label} (${r.via!.entry!.file}:${r.via!.entry!.line}) reads table ${r.via!.table}`); walk(r, "  "); });
  else {
    for (const r of all) {
      const j = r.json!, n = r.n;
      out.push(`  ${r.branch ? "  ↳" : `${steps.indexOf(j) + 1}.`.padEnd(3)} ${j.id.padEnd(24)} ${j.path}:${j.lines.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(",")}  ${j.flow.via}${j.flow.when ? `; ${j.flow.when}` : ""}`);
      for (const s of j.flow.stops.filter((x) => !/^(queue|callback|dynamic|unresolved)/.test(x)).slice(0, 4)) out.push(`        ■ ${s}`);
      if (j.boundary) out.push(`        ⚑ ${j.boundary.kind}: ${j.boundary.note}`);
    }
    out.push("", "(--tree prints every traced hop; --json prints the skeleton)");
  }
  if (boundaries.length && tree) { out.push("", "Boundaries static tracing cannot cross (the writer must explain these):"); for (const b of boundaries) out.push(`  ${b.step}: ${b.kind}: ${b.note}`); }
  if (omitted.length) { out.push("", `Hops with stores or boundaries left out of the skeleton (${omitted.length}); raise --max or start a flow there:`); for (const o of omitted) out.push(`  ${o.scope} (${o.at}): ${o.why}`); }
  return out.join("\n");
}

export const writeFlow = (atlas: Atlas, r: Flow, opts: { out?: string; force?: boolean }) => Effect.gen(function* () {
  const out = path.resolve(opts.out ?? atlas.content("..", "work", "flows", `${r.id}.json`));
  if ((yield* exists(out)) && !opts.force) return yield* new AtlasError({ message: `${out} exists; pass --force to replace it` });
  yield* writeJSON(out, r.walkthrough);
  return out;
});
