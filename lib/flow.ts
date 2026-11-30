import path from "node:path";
import * as Effect from "effect/Effect";
import { loadLines, readJSON, readText, writeJSON, type Atlas } from "./io.ts";
import { AtlasError } from "./util.ts";
import type { CallEntry, Calls, Cond, Files, Scope, Site, Units } from "./facts.ts";
import { CONTEXT_RE, FUNCTION_PARAMETER_MEMBER, boundTargets, callTargets, contradicts, findScopes, paramTargets, scopeChain, type Bind } from "./facts.ts";

interface Reader { e: CallEntry; at: string; hops: number }
interface Stop { kind: string; site: Site; system?: string; note?: string; tables?: { writes: string[]; reads: string[] }; table?: string; readers?: Reader[] }
interface Via {
  kind: string; site?: Site; entry?: CallEntry; named?: string; service?: string; member?: string; layer?: string;
  alternatives?: string[]; system?: string; registered?: Site[]; iface?: string; candidates?: number; table?: string; readAt?: string; others?: string[]; input?: Record<string, string>;
}
interface TraceNode {
  scope: string; file: string; start: number; end: number; via: Via | undefined; depth: number; kids: TraceNode[]; stops: Stop[]; keys: Site[]; hit: boolean;
  reentries?: { site: Site; to: string; kind: string }[]; parent?: TraceNode; from?: Site; crossed?: { kind: "queue" | "library"; to: string }; through?: string[];
}
interface Start { scope: string; entry?: CallEntry; named?: string }
type Span = [number, number];
interface StepRec { n: TraceNode; branch: boolean; parentStep: StepRec | null; hops: TraceNode[]; json?: Step }
interface Step {
  id: string; label: string; sub: string; from?: string; to?: string; path: string; lines: Span[]; expect: string[]; text: string; out?: string;
  boundary?: { kind: string; note: string | undefined }; branches?: Omit<Step, "out">[];
  flow: { scope: string; via: string; when?: string; calls: string[]; stops: string[]; hops?: string[]; alsoCalls?: string[] };
}

const ERROR_BRANCH = new Set(["handler", "catch"]);

interface FlowOpts { to?: string; via?: string; then?: string; max?: number; depth?: number; noCross?: boolean; id?: string; tree?: boolean }
export type Flow = Effect.Success<ReturnType<typeof flow>>;
export const flow = (atlas: Atlas, entryArg: string, opts: FlowOpts = {}) => Effect.gen(function* () {
  const calls: Calls | null = yield* readJSON(atlas.facts("calls.json"), null);
  if (!calls) return yield* new AtlasError({ message: "no facts/calls.json: call-level facts exist for TypeScript/JavaScript and Python; run `atlas analyze`, or trace this flow by hand with `atlas brief walkthrough`" });
  const units: Units = yield* readJSON(atlas.facts("units.json"), { framework: "", services: [], layers: [], externals: [], uses: [] });
  const head = (yield* readText(atlas.facts("head.txt"))).trim();
  const route = {
    hops: [yield* resolveStart(calls, entryArg), ...yield* Effect.forEach(names(opts.then), (x) => Effect.map(resolveStart(calls, x), (s) => ({ ...s, named: x })))],
    target: opts.to ? yield* resolveTarget(calls, units, opts.to) : null,
    via: yield* Effect.forEach(names(opts.via), (v) => { const xs = [...findScopes(calls, v), ...calls.sites.filter((s) => s.via === "define" && s.name === v).flatMap((s) => s.handlers!)]; return xs.length ? Effect.succeed({ v, xs }) : Effect.fail(new AtlasError({ message: `--via "${v}" matches no declaration` })); }),
  };
  const traced = trace(calls, units, yield* readJSON(atlas.facts("files.json")), head, entryArg, opts, route);
  if (traced.error !== undefined) return yield* new AtlasError({ message: traced.error });
  return traced.skeleton(yield* loadLines(atlas.at(head), traced.files));
});
const names = (list = "") => list.split(",").map((x) => x.trim()).filter(Boolean);

interface Route { hops: Start[]; target: Target | null; via: { v: string; xs: string[] }[] }
function trace(calls: Calls, units: Units, files: Files, head: string, entryArg: string, opts: FlowOpts, { hops, target, via: viaNamed }: Route) {
  const { scopes, sites, impls } = calls;
  const maxSteps = opts.max ?? 12, maxDepth = opts.depth ?? 16;

  const byScope = new Map<string, Site[]>(), children = new Map<string, Scope[]>(), order = new Map(sites.map((s, i) => [s, i]));
  for (const s of sites) (byScope.get(s.scope) ?? byScope.set(s.scope, []).get(s.scope)!).push(s);
  for (const sc of Object.values(scopes)) if (sc.parent) (children.get(sc.parent) ?? children.set(sc.parent, []).get(sc.parent)!).push(sc);
  const scopeOf = (id: string) => scopes[id] ?? (id.endsWith("#(top-level)") ? { id, file: id.split("#")[0], name: "(top-level)", start: 1, end: files[id.split("#")[0]]?.loc ?? 0 } : null);
  const ownSites = (id: string): Site[] => {
    const out = [...(byScope.get(id) ?? [])];
    for (const c of children.get(id) ?? []) if (c.inline) out.push(...ownSites(c.id));
    return out.sort((a, b) => +!!a.cond - +!!b.cond || order.get(a)! - order.get(b)!);
  };
  const implOf = new Map<string, { service: string; member: string }>();
  for (const [service, members] of Object.entries(impls)) for (const [member, xs] of Object.entries(members)) for (const x of xs) implOf.set(x, { service, member });
  const nameOf = (id: string) => { const im = implOf.get(id); return im ? `${shortId(im.service)}.${im.member}` : scopes[id]?.name ?? shortId(id); };
  const partOf = (id: string) => { const im = implOf.get(id), top = scopeChain(scopes, id).at(-1); return im ? shortId(im.service) : top ? scopes[top].name : path.posix.basename(id.split("#")[0]); };
  const services = new Map(units.services.map((s) => [s.id, s]));
  const layerOf = new Map(units.layers.map((l) => [l.id, l]));
  const dispatchTargets = (s: Site) => s.param ? paramTargets(calls.binds, s.param, s.member!) : calls.ifaceImpls[s.ifaceKey!]?.[s.member!] ?? [];
  const callers = new Map<string, Site[]>();
  const addCaller = (to: string, s: Site) => (callers.get(to) ?? callers.set(to, []).get(to)!).push(s);
  for (const s of sites) {
    for (const t of callTargets(impls, s)) addCaller(t, s);
    if (s.via === "register" || s.via === "define") for (const h of s.handlers!) addCaller(h, s);
    if (s.via === "next") addCaller(s.to!, s);
    if (s.via === "dynamic") for (const t of dispatchTargets(s)) addCaller(t, s);
  }
  const bound = new Map<string, string[]>();
  for (const s of sites) if (s.via === "register" && s.bind) (bound.get(s.bind) ?? bound.set(s.bind, []).get(s.bind)!).push(...s.handlers!);
  for (const s of sites) if (s.via === "external" && s.bind) for (const h of bound.get(s.bind) ?? []) addCaller(h, s);
  const entryScope = new Map<string, CallEntry[]>();
  for (const e of calls.entries) (entryScope.get(e.unit) ?? entryScope.set(e.unit, []).get(e.unit)!).push(e);
  const entriesReaching = (read: Site) => {
    const found = new Map<CallEntry, number>();
    const enter = (scope: string, at: number, n: number) => {
      const inside = scopeChain(scopes, scope).flatMap((up) => entryScope.get(up) ?? []).filter((e) => e.line <= at && at <= e.end);
      for (const e of inside) if (!found.has(e)) found.set(e, n);
      return inside.length > 0;
    };
    const hops = new Map([[read.scope, 0]]), q = enter(read.scope, read.line, 0) ? [] : [read.scope];
    while (q.length && hops.size < 3000) {
      const cur = q.shift()!, n = hops.get(cur)! + 1;
      for (const up of [...scopeChain(scopes, cur), cur]) for (const s of callers.get(up) ?? []) {
        if (!enter(s.scope, s.line, n) && !hops.has(s.scope)) { hops.set(s.scope, n); q.push(s.scope); }
      }
    }
    return [...found].map(([e, hops]) => ({ e, hops }));
  };

  const namedBy = new Map<string, Site[]>();
  for (const s of sites) if (s.via === "next") (namedBy.get(s.to!) ?? namedBy.set(s.to!, []).get(s.to!)!).push(s);
  const registrationsByBinding = new Map<string, Site[]>();
  for (const s of sites) if (s.via === "register" && s.bind) (registrationsByBinding.get(s.bind) ?? registrationsByBinding.set(s.bind, []).get(s.bind)!).push(s);
  const start = hops[0];
  const viaScopes = new Set(viaNamed.flatMap((x) => x.xs));
  const followTargets = (s: Site): string[] => s.via === "call" || s.via === "service" ? callTargets(impls, s)
    : s.via === "next" ? [s.to!]
    : s.via === "dynamic" ? dispatchTargets(s)
    : s.via === "define" ? s.handlers!
    : s.via === "external" && s.bind ? (registrationsByBinding.get(s.bind) ?? []).flatMap((r) => r.handlers!) : [];
  const upFrom = (seeds: Iterable<string>) => {
    const dist = new Map<string, number>(), q = [...seeds];
    for (const x of q) dist.set(x, 0);
    while (q.length && dist.size < 20000) {
      const cur = q.shift()!;
      for (const up of [...scopeChain(scopes, cur), ...(callers.get(cur) ?? []).map((x) => x.scope)]) if (!dist.has(up)) { dist.set(up, dist.get(cur)! + 1); q.push(up); }
    }
    return dist;
  };
  const targetSeeds = target ? [...target.scopes, ...sites.filter((s) => target.sites(s)).map((s) => s.scope)] : [];
  const leadsToVia = new Map<string, number>();
  for (const v of viaScopes) for (const x of upFrom([v]).keys()) leadsToVia.set(x, (leadsToVia.get(x) ?? 0) + 1);
  const leadsToTarget = upFrom(targetSeeds);
  const ruledOut = (h: string, input: Record<string, string> | undefined) => !!input && !leadsToVia.has(h) && !!namedBy.get(h)?.every((x) => contradicts(x.when ?? [], input));
  const throughVia = (n: TraceNode) => { for (let p: TraceNode | undefined = n; p; p = p.parent) if (viaScopes.has(p.scope)) return true; return false; };

  let visited = new Set<string>();
  let budget = 0;
  const nearness = (file: string) => { let n = 0; for (const v of visited) if (path.posix.dirname(scopeOf(v)?.file ?? "") === path.posix.dirname(file)) n++; return n; };
  const definedOnPath = (id: string, from: TraceNode) => { for (let p: TraceNode | undefined = from; p; p = p.parent) if (id.startsWith(p.scope + ".")) return true; return false; };
  const nearest = (ids: string[], from: TraceNode) => {
    return ids.map((id, i) => ({ id, i, passed: definedOnPath(id, from), n: nearness(scopeOf(id)?.file ?? "") })).sort((a, b) => +b.passed - +a.passed || b.n - a.n || a.i - b.i)[0];
  };
  const isHit = (scopeId: string) => !!target && (target.scopes.has(scopeId) || scopeChain(scopes, scopeId).some((x) => target.scopes.has(x)));
  const visit = (scopeId: string, via: Via | undefined, depth: number, range?: Span, parent?: TraceNode): TraceNode => {
    const sc = scopeOf(scopeId);
    const node: TraceNode = { scope: scopeId, file: sc?.file!, start: sc?.start!, end: sc?.end!, via, depth, kids: [], stops: [], keys: [], hit: isHit(scopeId), parent };
    visited.add(scopeId);
    if (!sc || budget-- <= 0) return node;
    if (node.hit) {
      for (const s of ownSites(scopeId)) if (s.via === "sql") node.stops.push({ kind: "store", system: s.system, tables: { writes: s.writes!, reads: s.reads! }, site: s });
      return node;
    }
    const follow = (to: string, s: Site, how: Via, cond?: Cond) => {
      let owner = to;
      while (scopes[owner]?.inline && scopes[owner].parent) owner = scopes[owner].parent!;
      if (visited.has(to) || (owner !== to && onPath(node, owner))) { (node.reentries ??= []).push({ site: s, to, kind: how.kind }); return; }
      if (depth >= maxDepth) return;
      const k = visit(to, { ...how, site: cond ? { ...s, cond } : s }, depth + 1, undefined, node);
      node.kids.push(k);
      k.from = s;
    };
    const own = ownSites(scopeId), chosenBinds = new Map<string, Bind>();
    const viaFirst = (ids: string[]) => [...ids].sort((a, b) => (leadsToVia.get(b) ?? 0) - (leadsToVia.get(a) ?? 0));
    const pref = (s: Site) => Math.max(0, ...followTargets(s).map((t) => leadsToVia.get(t) ?? 0));
    for (const s of [...own].sort((a, b) => pref(b) - pref(a))) {
      if (range && (s.line < range[0] || s.line > range[1])) continue;
      if (target?.sites(s)) { node.stops.push({ kind: "target", site: s }); node.hit = true; continue; }
      if (s.via === "call") { if (!scopeChain(scopes, scopeId).includes(s.to!)) follow(s.to!, s, { kind: "call" }); else if (s.ref) (node.reentries ??= []).push({ site: s, to: s.to!, kind: "enclosing" }); }
      else if (s.via === "service") {
        const im = (impls[s.service!]?.[s.member!] ?? []).filter((x) => scopes[x]);
        if (im.length) { for (const t of viaFirst(im)) follow(t, s, { kind: "service", service: s.service!, member: s.member!, layer: layerAbove(t), alternatives: im.length > 1 ? im : undefined }); }
        else {
          const svc = services.get(s.service!);
          const providers = svc?.providedBy ?? [];
          node.stops.push({ kind: "unresolved", site: s, note: `\`${s.text}\` calls ${shortId(s.service!)}.${s.member}; ${providers.length ? `it is provided by ${providers.map(shortId).join(", ")}, but no member named ${s.member} was found there (built dynamically, or by a library)` : "no layer in the repository provides it"}` });
        }
      } else if (s.via === "sql") node.stops.push({ kind: "store", system: s.system, tables: { writes: s.writes!, reads: s.reads! }, site: s });
      else if (s.via === "external") {
        node.stops.push({ kind: s.store ? "store" : "external", system: s.system, site: s });
        const regs = (s.bind && registrationsByBinding.get(s.bind)) || [];
        const hs = [...new Set(regs.flatMap((r) => r.handlers!))].filter((h) => !scopeChain(scopes, scopeId).includes(h));
        if (hs.length) {
          node.stops.push({ kind: "callback", system: s.system, site: s, note: `\`${s.text}\` hands control to ${s.system}, which calls back the handlers registered on the same client: ${regs.slice(0, 4).map((r) => `\`${r.text}\` → ${nameOf(r.handlers![0])} (${r.file}:${r.line})`).join(", ")}${regs.length > 4 ? ", …" : ""}; which one runs depends on the input` });
          for (const h of viaFirst(hs)) follow(h, s, { kind: "callback", system: s.system!, registered: regs.filter((r) => r.handlers!.includes(h)) }, { kind: "callback", test: s.text, line: s.line });
        }
      } else if (s.via === "dynamic" && s.param) {
        const all = calls.binds[s.param.fn], earlier = chosenBinds.get(s.param.fn);
        const passedHere = all.find((b) => onPath(node, b.scope));
        const toward = all.filter((b) => b.args.flatMap((a) => Object.values(a ?? {})).flatMap((v) => boundTargets(calls.binds, v)).some((x) => leadsToVia.has(x) || leadsToTarget.has(x)));
        const pool = toward.length ? toward : all;
        const b = earlier ?? passedHere ?? (pool.length > 1 ? pool[nearest(pool.map((x) => x.scope), node).i] : pool[0]);
        const guessed = !earlier && !passedHere && all.length > 1;
        chosenBinds.set(s.param.fn, b);
        const passed = b.args[s.param.i]?.[s.member!], args = passed ? boundTargets(calls.binds, passed) : [];
        const arg = args.length > 1 ? nearest(args, node).id : args[0];
        node.stops.push({ kind: "dynamic", site: s, note: `\`${s.text}\` calls ${s.iface}${s.member === FUNCTION_PARAMETER_MEMBER ? "" : `.${s.member}`} (declared at ${s.decl}), which the call that built it binds; followed the call at ${b.file}:${b.line} (${all.length === 1 ? "the only one" : earlier ? "taken for another parameter" : passedHere ? "on this path" : toward.length ? `on the way to --to or --via, of ${all.length}` : `nearest the code this flow has run, of ${all.length}; name another with --via`}), which passes ${arg ? nameOf(arg) : "nothing the trace can follow here, such as an inline function"}` });
        if (arg) follow(arg, s, { kind: "dynamic", iface: s.iface!, member: s.member!, candidates: all.length }, guessed ? { kind: "dynamic", test: s.text, line: s.line } : undefined);
      } else if (s.via === "dynamic") {
        const cand = (calls.ifaceImpls[s.ifaceKey!]?.[s.member!] ?? []).filter((x) => scopes[x]);
        const named = cand.filter((t) => leadsToVia.has(t));
        const pool = named.length ? named : cand;
        const near = pool.length > 1 ? nearest(pool, node) : null;
        const go = near ? [near.id] : pool;
        node.stops.push({ kind: "dynamic", site: s, note: `\`${s.text}\` calls ${s.iface}${s.member === FUNCTION_PARAMETER_MEMBER ? "" : `.${s.member}`} (declared at ${s.decl}), which is bound at runtime; ${!cand.length ? "nothing in the repository is bound to it" : cand.length === 1 ? `the only candidate in the repository, ${nameOf(cand[0])}, is followed` : `${cand.length} candidates (${cand.slice(0, 4).map(nameOf).join(", ")}); followed: ${go.map(nameOf).join(", ")}, ${near?.passed ? "passed in by the code on this path" : !near ? "on the way to --to or --via" : named.length ? "nearest the code this flow has run of those on the way to --to or --via" : "nearest the code this flow has run; name another with --via"}`}` });
        for (const t of go) follow(t, s, { kind: "dynamic", iface: s.iface!, member: s.member!, candidates: cand.length }, cand.length > 1 ? { kind: "dynamic", test: s.text, line: s.line } : undefined);
      } else if (s.via === "register") node.stops.push({ kind: "register", system: s.system, site: s, note: `\`${s.text}\` hands ${s.handlers!.map(nameOf).join(", ")} to ${s.system}, which calls it later` });
      else if (s.via === "define") {
        const input = node.via?.site?.input, out = s.handlers!.filter((h) => ruledOut(h, input));
        node.stops.push({ kind: "callback", system: s.system, site: s, note: `\`${s.text}\` hands ${s.handlers!.map(nameOf).join(", ")} to ${s.system}, which calls them later, each one going on to the function it names next${out.length ? `; the input handed over at ${node.via!.site!.file}:${node.via!.site!.line} rules out ${out.map(nameOf).join(", ")}, which the definition picks only for other values of it` : ""}${!out.length && s.handlers!.length > 1 ? "; which one runs depends on the input" : ""}` });
        for (const h of viaFirst(s.handlers!.filter((h) => !out.includes(h)))) follow(h, s, { kind: "define", system: s.system!, input }, out.length || s.handlers!.length < 2 ? undefined : { kind: "callback", test: s.system, line: s.line });
      } else if (s.via === "next") {
        const input = node.via?.input;
        if (input && contradicts(s.when ?? [], input) && !leadsToVia.has(s.to!)) continue;
        node.stops.push({ kind: "callback", system: s.system, site: s, note: `\`${s.text}\` names ${nameOf(s.to!)} as the function to run next; ${s.system} calls it later` });
        const decided = !!input && !!s.when?.length && s.when.every((g) => g.field in input);
        follow(s.to!, decided ? { ...s, cond: undefined } : s, { kind: "next", system: s.system!, input });
      }
    }
    node.kids.sort((a, b) => order.get(a.from!)! - order.get(b.from!)!);
    node.stops.sort((a, b) => order.get(a.site)! - order.get(b.site)!);
    return node;
  };
  const layerAbove = (id: string) => scopeChain(scopes, id).find((x) => layerOf.has(x));
  const walkNodes = (n: TraceNode, f: (n: TraceNode) => void): void => { f(n); n.kids.forEach((k) => walkNodes(k, f)); };
  const trace = (scope: string, via: Via) => { budget = 800; return visit(scope, via, 0, via.entry && [via.entry.line, via.entry.end]); };

  const byReader = (x: Reader, y: Reader) => (leadsToVia.get(y.e.unit) ?? 0) - (leadsToVia.get(x.e.unit) ?? 0) || +(x.e.kind === "background") - +(y.e.kind === "background") || x.hops - y.hops || nearness(y.e.file) - nearness(x.e.file);
  const writers = new Map<string, Set<CallEntry>>();
  const writtenBy = (t: string) => writers.get(t) ?? writers.set(t, new Set(sites.filter((s) => s.via === "sql" && s.writes!.includes(t)).flatMap((s) => entriesReaching(s).map(({ e }) => e)))).get(t)!;
  const annotateQueues = (root: TraceNode) => walkNodes(root, (n) => {
    if (n.hit) return;
    for (const st of [...n.stops]) {
      if (st.kind !== "store" || !st.tables?.writes.length) continue;
      for (const t of st.tables.writes) {
        const readers = sites.filter((s) => s.via === "sql" && s.from === t && s.ordered && !visited.has(s.scope) && !/migrat/i.test(s.scope))
          .flatMap((s) => entriesReaching(s).filter(({ e }) => e.unit !== root.scope && ["main", "worker", "process", "background"].includes(e.kind) && writtenBy(t).has(e)).map(({ e, hops }) => ({ e, hops, at: `${s.file}:${s.line}` })))
          .filter((r, i, a) => a.findIndex((x) => x.e.unit === r.e.unit) === i)
          .sort(byReader);
        if (readers.length) n.stops.push({ kind: "queue", table: t, site: st.site, readers, note: `writes table \`${t}\`, which ${readers.slice(0, 3).map((r) => `${r.e.kind} ${r.e.label} (reads at ${r.at})`).join(", ")} picks up later; static tracing cannot follow the row, so the flow continues at the reader` });
      }
    }
  });
  const reached = (n: TraceNode): boolean => n.hit || n.kids.some(reached);
  const segments: TraceNode[] = [], reachingHops: TraceNode[] = [];
  const crossed = new Set<string>();
  hops.forEach((h, hi) => {
  visited = new Set();
  const root = trace(h.scope, hi ? { kind: "then", entry: h.entry, named: h.named } : { kind: "entry", entry: h.entry });
  annotateQueues(root);
  const first = segments.length;
  segments.push(root);
  while (!opts.noCross) {
    const seg = segments.at(-1)!;
    if (reached(seg)) break;
    const toVia = upFrom([...viaScopes].filter((v) => !visited.has(v)));
    const rank = (scope: string) => toVia.has(scope) ? 2 : leadsToTarget.has(scope) || isHit(scope) ? 1 : 0;
    const queues: { n: TraceNode; st: Stop }[] = [];
    walkNodes(seg, (n) => { for (const st of n.stops) if (st.kind === "queue" && !crossed.has(st.table!)) queues.push({ n, st }); });
    queues.sort((a, b) => +throughVia(b.n) - +throughVia(a.n) || byReader(a.st.readers![0], b.st.readers![0]));
    const handedTo = new Map<string, TraceNode>();
    const runBy = (n: TraceNode) => +!!n.via?.system * 1000 + n.depth;
    walkNodes(seg, (n) => { for (const x of [n.via?.system, ...n.stops.map((st) => st.system)]) if (x && runBy(n) >= (handedTo.has(x) ? runBy(handedTo.get(x)!) : -1)) handedTo.set(x, n); });
    const defined = sites.filter((d) => d.via === "define" && handedTo.has(d.system!));
    const tries = [
      ...queues.flatMap(({ n, st }) => st.readers!.map((r) => ({ n, scope: r.e.unit, crossing: { kind: "queue" as const, to: st.table! }, via: { kind: "queue", table: st.table, entry: r.e, site: st.site, readAt: r.at, others: st.readers!.filter((x) => x !== r).map((x) => `${x.e.kind} ${x.e.label}`) } }))),
      ...defined.flatMap((d) => d.handlers!.filter((h) => !visited.has(h) && rank(h)).map((h) => ({ n: handedTo.get(d.system!)!, scope: h, crossing: { kind: "library" as const, to: d.system! }, via: { kind: "library", system: d.system, site: d, others: defined.filter((x) => x.system === d.system && x !== d).map((x) => x.name ?? nameOf(x.scope)) } }))),
    ].sort((a, b) => rank(b.scope) - rank(a.scope)).slice(0, target ? 8 : 1).filter((t, _, all) => rank(all[0].scope) < 2 || t === all[0]);
    const before = visited;
    let pick: { t: (typeof tries)[number]; tr: TraceNode; visited: Set<string> } | null = null;
    for (const t of tries) {
      visited = new Set(before);
      const tr = trace(t.scope, t.via);
      if (!pick || reached(tr)) pick = { t, tr, visited };
      if (reached(tr)) break;
    }
    if (!pick) break;
    visited = pick.visited;
    if (pick.t.crossing.kind === "queue") crossed.add(pick.t.crossing.to);
    pick.t.n.crossed = pick.t.crossing;
    annotateQueues(pick.tr);
    segments.push(pick.tr);
  }
  if (segments.slice(first).some(reached)) reachingHops.push(...segments.slice(first));
  });

  const matters = (st: Stop) => st.kind !== "external" || !opts.to;
  const leafWorthShowing = (n: TraceNode) => n.depth === 1 && !n.kids.length && n.via?.kind === "call" && !n.via.site!.ref && /^[a-z]/.test(shortId(n.scope).split(".").pop()!);
  const callersInTrace = new Map<string, Set<string>>(), writing = new Set<string>();
  segments.forEach((seg) => walkNodes(seg, (n) => {
    if (n.stops.some((s) => s.kind === "store" && !!s.tables?.writes.length)) writing.add(n.scope);
    for (const to of [...n.kids.map((k) => k.scope), ...(n.reentries ?? []).map((r) => r.to)]) (callersInTrace.get(to) ?? callersInTrace.set(to, new Set()).get(to)!).add(n.scope);
  }));
  for (const q = [...writing]; q.length;) for (const up of callersInTrace.get(q.pop()!) ?? []) if (!writing.has(up)) { writing.add(up); q.push(up); }
  const keep = (n: TraceNode, segRoot: TraceNode): boolean => {
    n.kids = n.kids.filter((k) => keep(k, segRoot));
    if (n === segRoot || viaScopes.has(n.scope)) return true;
    if (reachingHops.includes(segRoot)) return n.hit || !!n.crossed || n.kids.length > 0 || writing.has(n.scope);
    return n.hit || !!n.crossed || n.kids.length > 0 || n.stops.some(matters) || leafWorthShowing(n);
  };
  const traced = new Set<string>();
  segments.forEach((s) => walkNodes(s, (n) => traced.add(n.scope)));
  const deadEnd = (seeds: string[]) => {
    const dist = upFrom(seeds);
    let close: TraceNode | undefined;
    segments.forEach((seg) => walkNodes(seg, (n) => { if (dist.has(n.scope) && (!close || dist.get(n.scope)! <= dist.get(close.scope)!)) close = n; }));
    if (close) return `the trace gets closest at ${nameOf(close.scope)} (${close.file}:${close.start}), ${dist.get(close.scope)} calls away`;
    const from = [
      ...calls.entries.filter((e) => dist.has(e.unit)).map((e) => `${e.kind} ${e.label} (${e.file}:${e.line})`),
      ...sites.filter((d) => d.via === "define").flatMap((d) => d.handlers!.filter((h) => dist.has(h)).map((h) => `${nameOf(h)}, which ${d.system} calls back (${d.file}:${d.line})`)),
    ];
    return `nothing traced leads there${from.length ? `; it is reached from ${from.slice(0, 3).join(", ")}` : ""}`;
  };
  const unreached = viaNamed.filter(({ xs }) => !xs.some((x) => traced.has(x)));
  if (unreached.length) return { error: `--via ${unreached.map(({ v }) => `"${v}"`).join(", ")}: no traced path from ${entryArg} reaches it; ${deadEnd(unreached.flatMap(({ xs }) => xs))}` };
  segments.forEach((s) => keep(s, s));
  if (target && !reachingHops.length) return { error: calls.entries.some((e) => target.scopes.has(e.unit))
    ? `${opts.to} is an entry point that nothing traced from ${entryArg} calls; when something outside the code hands over to it, such as a browser, a person or a scheduler, name it with --then`
    : `no traced path from ${entryArg} reaches ${opts.to}; ${deadEnd(targetSeeds)} (calls, services, callbacks${opts.noCross ? "" : " and queues"}; try a larger --depth, or \`atlas query path\`)` };
  walkNodes({ kids: segments } as TraceNode, (n) => {
    if (!n.scope) return;
    const handedOn = (n.reentries ?? []).filter((r) => r.kind !== "call" || writing.has(r.to)).map((r) => r.site);
    n.keys = [...n.kids.map((k) => k.from!), ...n.stops.map((s) => s.site), ...handedOn].filter(Boolean).sort((a, b) => order.get(a)! - order.get(b)!).filter((s, i, a) => a.findIndex((x) => x.line === s.line && x.text === s.text) === i);
  });

  const BOUND = new Set(["queue", "callback", "dynamic", "unresolved"]);
  const cands: TraceNode[] = [];
  segments.forEach((s) => walkNodes(s, (n) => cands.push(n)));
  const spine = new Set<TraceNode>(), pathEnds = new Set<TraceNode>();
  for (const seg of segments) {
    const hits: TraceNode[] = [], ends: TraceNode[] = [];
    walkNodes(seg, (n) => { if (n.hit) hits.push(n); else if (n.crossed || viaScopes.has(n.scope)) ends.push(n); });
    const viaHits = hits.filter(throughVia);
    ends.push(...(viaHits.length ? viaHits : hits));
    for (const n of ends) pathEnds.add(n);
    if (!ends.length) walkNodes(seg, (n) => { if (!ends.length || n.depth > ends[0].depth) ends[0] = n; });
    for (const n of ends) for (let p: TraceNode | undefined = n; p; p = p.parent) spine.add(p);
  }
  const choices: string[] = [];
  const spineScopes = new Set([...spine].map((n) => n.scope));
  for (const seg of reachingHops) walkNodes(seg, (n) => {
    if (!spine.has(n)) return;
    if (n.via?.site?.cond) choices.push(`${nameOf(n.scope)}, ${condText(n.via.site.cond)} of ${n.via.site.file}`);
    const others = [...callersInTrace.get(n.scope) ?? []].filter((c) => !spineScopes.has(c));
    if (n.parent && others.length) choices.push(`${nameOf(n.scope)}, reached from ${nameOf(n.parent.scope)}; the trace also reaches it from ${others.slice(0, 3).map(nameOf).join(", ")}`);
  });
  const score = (n: TraceNode) => {
    if (segments.includes(n)) return -100;
    if ((n.hit || n.crossed) && spine.has(n)) return -50;
    if (viaScopes.has(n.scope) && spine.has(n)) return -48;
    if (spine.has(n)) return (n.stops.some((x) => BOUND.has(x.kind)) ? -45 : -40) + n.depth;
    const c = n.via?.site?.cond?.kind;
    return n.depth * 2 + (c ? (ERROR_BRANCH.has(c) ? 3 : 1) : 0) - (n.stops.some((s) => BOUND.has(s.kind) || s.kind === "store") ? 1 : 0);
  };
  const chosen = new Set<TraceNode>(pathEnds), shown = new Set([...pathEnds].map((n) => n.scope));
  let room = Math.max(3, maxSteps);
  for (const [n] of cands.map((n, i) => [n, i] as const).sort((a, b) => score(a[0]) - score(b[0]) || a[1] - b[1])) {
    if (room > 0 && !shown.has(n.scope)) { chosen.add(n); shown.add(n.scope); room--; }
  }
  const below = (n: TraceNode): boolean => n.kids.some((k) => chosen.has(k) || below(k));
  const all: StepRec[] = [];
  const emit = (n: TraceNode, parentStep: StepRec | null, branchRec: StepRec | null, through: string[]): void => {
    if (!chosen.has(n)) { n.kids.forEach((k) => emit(k, parentStep, branchRec, [...through, n.scope])); return; }
    n.through = through;
    if (branchRec) { branchRec.hops.push(n); n.kids.forEach((k) => emit(k, parentStep, branchRec, [])); return; }
    const c = n.via?.site?.cond?.kind;
    const branch = !!parentStep && !spine.has(n) && (!!target || (!!c && (ERROR_BRANCH.has(c) || !below(n))));
    const rec: StepRec = { n, branch, parentStep, hops: [] };
    all.push(rec);
    n.kids.forEach((k) => emit(k, branch ? parentStep : rec, branch ? rec : null, []));
  };
  for (const s of segments) emit(s, null, null, []);
  const omitted = cands.filter((n) => !chosen.has(n) && n.stops.some((s) => BOUND.has(s.kind) || s.kind === "store")).slice(0, 15)
    .map((n) => ({ scope: n.scope, at: `${n.file}:${n.start}`, why: `not in the skeleton (--max ${maxSteps}): ${n.stops.filter((s) => s.kind !== "target").map((s) => s.kind).filter((k, i, a) => a.indexOf(k) === i).join(", ")}` }));

  const skeleton = (read: (f: string) => string[] | null) => {
  const kebab = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replace(/^-|-$/g, "");
  const baseOf = (scope: string) => kebab(scope.split("#")[1].split(".").pop()!.replace(/@\d+$/, "")) || "step";
  const bases = all.map((r) => baseOf(r.n.scope));
  const ids = new Set<string>();
  const idFor = (r: StepRec) => {
    const base = baseOf(r.n.scope), file = kebab(path.posix.basename(r.n.file).replace(/\.\w+$/, ""));
    const named = bases.filter((b) => b === base).length > 1 && file !== base ? `${file}-${base}` : base;
    let id = named, i = 2;
    while (ids.has(id)) id = `${named}-${i++}`;
    ids.add(id);
    return id;
  };
  const unitOf = (n: TraceNode): string => !n.parent || n.via?.kind === "callback" || n.via?.kind === "dynamic" ? partOf(n.scope)
    : n.via?.kind === "service" ? shortId(n.via.service!)
    : n.via?.kind === "define" ? partOf(n.via.site!.scope)
    : unitOf(n.parent);
  const handOff = (s: Stop) => s.kind === "callback" || s.kind === "register" ? s.system
    : s.site.via === "sql" ? s.site.writes![0]
    : s.site.via === "external" && !/transaction/i.test(s.site.text) && !CONTEXT_RE.test(s.site.system!) ? s.site.system : undefined;
  const fromOf = (n: TraceNode) => n.via?.kind === "queue" ? n.via.table!
    : n.via?.kind === "define" || n.via?.kind === "callback" || n.via?.kind === "next" || n.via?.kind === "library" ? n.via.system!
    : n.parent ? unitOf(n.parent) : undefined;
  const toOf = (n: TraceNode) => {
    if (n.crossed?.kind === "queue") return n.crossed.to;
    const from = fromOf(n), own = unitOf(n);
    return own !== from ? own : n.stops.map(handOff).find((x) => x && x !== from) ?? own;
  };
  const node = (r: StepRec): Step => {
    const n = r.n;
    const L = read(n.file) ?? [];
    const ent = n.via?.entry;
    const entrySpan: Span[] = ent ? [[ent.line, Math.min(ent.end, ent.line + 2)]] : [];
    const whole = !ent && n.end - n.start <= 24 && n.keys.length < 3;
    const head: Span[] = entrySpan.length ? [] : whole ? [[n.start, n.end]] : [[n.start, n.keys.length ? n.start : Math.min(n.end, n.start + 6)]];
    const handedOver = n.stops.flatMap((s) => s.site.handlers ?? []).map((h) => scopes[h]).filter((h) => h?.file === n.file).map((h): Span => [h.start, h.start]);
    const keyed = n.keys.filter((s) => s.file === n.file).slice(0, 5).map((s): Span => [s.line, Math.min(s.end ?? s.line, s.line + 6)]);
    const spans: Span[] = [...entrySpan, ...head, ...handedOver, ...keyed];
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
      : n.via?.kind === "library"
      ? { kind: "callback", note: `nothing in the code calls this from the step before: ${n.via.system} runs it later, as a definition handed to it at ${n.via.site!.file}:${n.via.site!.line}${n.via.others!.length ? `, one of ${n.via.others!.length + 1} (also ${n.via.others!.slice(0, 4).join(", ")}${n.via.others!.length > 4 ? ", …" : ""})` : ""}` }
      : n.via?.kind === "queue"
      ? { kind: "queue", note: `picks up rows of table \`${n.via.table}\` written at ${n.via.site!.file}:${n.via.site!.line}, reading them at ${n.via.readAt}; nothing in the code calls this from the step before${n.via.others!.length ? `, and other readers exist (${n.via.others!.slice(0, 3).join(", ")})` : ""}` }
      : n.stops.find((s) => BOUND.has(s.kind));
    const sc = scopeOf(n.scope);
    const out: Step = {
      id: idFor(r),
      label: "",
      sub: `${path.posix.basename(n.file)} · ${nameOf(n.scope)}`,
      ...(r.branch ? {} : { ...(fromOf(n) ? { from: fromOf(n) } : {}), to: toOf(n) }),
      path: n.file,
      lines,
      expect,
      text: "",
      ...(r.branch ? {} : { out: "" }),
      ...(bound ? { boundary: { kind: bound.kind, note: bound.note } } : {}),
      flow: {
        scope: n.scope,
        via: describeVia(n.via, n.through, nameOf),
        ...(n.via?.site?.cond ? { when: condText(n.via.site.cond) } : {}),
        calls: n.keys.map((s) => `${s.file}:${s.line} ${s.text}`),
        stops: n.stops.filter((s) => s.kind !== "target").map((s) => stopText(s)),
        ...(r.hops.length ? { hops: r.hops.map((h) => `${h.scope} (${h.file}:${h.start})`) } : {}),
        ...(n.reentries ? { alsoCalls: [...new Set(n.reentries.map((r) => nameOf(r.to)))] } : {}),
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
      ...(target ? { to: opts.to, choices } : {}),
      boundaries,
      omitted,
      note: "Derived from facts/calls.json. Fill in every empty label, text and out, the title, sub, background, intuition, omits and quiz; explain each step with a boundary. Keep path, lines and expect unless the code says otherwise; delete the flow fields when done.",
    },
  };
  return { id, walkthrough: wt, boundaries, text: render(segments, start, boundaries, omitted, all, steps, opts.tree, choices, nameOf) };
  };
  return { files: [...new Set(all.map((r) => r.n.file))], skeleton };
}

const resolveStart = (calls: Calls, q: string) => Effect.gen(function* () {
  const es = calls.entries;
  const low = q.toLowerCase();
  const fl = q.match(/^(.+):(\d+)$/);
  if (fl) {
    const inFile = (f: string) => f === fl[1] || f.endsWith("/" + fl[1]), at = +fl[2];
    const scopes = Object.values(calls.scopes).filter((s) => inFile(s.file));
    const files = [...new Set([...es.filter((e) => inFile(e.file)).map((e) => e.file), ...scopes.map((s) => s.file)])];
    if (files.length > 1) return yield* new AtlasError({ message: `"${fl[1]}" matches several files; use one of:\n  ${files.join("\n  ")}` });
    const inner = [
      ...es.filter((e) => inFile(e.file) && e.line <= at && at <= e.end).map((e) => ({ size: e.end - e.line, hit: { scope: e.unit, entry: e } as Start })),
      ...scopes.filter((s) => s.start <= at && at <= s.end).map((s) => ({ size: s.end - s.start, hit: { scope: s.id } as Start })),
    ].sort((a, b) => a.size - b.size || +!!b.hit.entry - +!!a.hit.entry)[0];
    if (inner) return inner.hit;
  }
  for (const xs of [es.filter((e) => entryNamed(e, q)), es.filter((e) => e.label.toLowerCase().includes(low) || e.unit.split("#")[1] === q)]) {
    if (xs.length > 1) return yield* new AtlasError({ message: `"${q}" matches several entry points; use one of:\n  ${xs.map((e) => `${e.file}:${e.line}  (${e.kind} ${e.label})`).join("\n  ")}` });
    if (xs.length) return { scope: xs[0].unit, entry: xs[0] };
  }
  const sc = findScopes(calls, q);
  if (sc.length === 1) return { scope: sc[0] };
  if (sc.length > 1) return yield* new AtlasError({ message: `"${q}" is ambiguous; use one of:\n  ${sc.slice(0, 20).join("\n  ")}` });
  return yield* new AtlasError({ message: `no entry point or declaration matches "${q}"; see \`atlas query entries\`` });
});
const entryNamed = (e: CallEntry, q: string) => [e.label, `${e.kind} ${e.label}`].some((x) => x.toLowerCase() === q.toLowerCase());
type Target = Effect.Success<ReturnType<typeof resolveTarget>>;
const resolveTarget = (calls: Calls, units: Units, q: string) => Effect.gen(function* () {
  const ext = units.externals.find((x) => x.name === q || x.name.split(".").pop() === q);
  const scopesHit = new Set([...findScopes(calls, q), ...calls.entries.filter((e) => entryNamed(e, q)).map((e) => e.unit)]);
  const svc = units.services.find((s) => s.name === q || s.id === q);
  if (svc) for (const ims of Object.values(calls.impls[svc.id] ?? {})) for (const i of ims) scopesHit.add(i);
  const table = q.replace(/^table:/, "");
  const call = (s: Site) => s.via !== "call" && (s.text === q || String(s.text).endsWith("." + q));
  const sitePred = (s: Site) => call(s) || (ext && (s.service === `external:${ext.name}` || s.system === ext.name)) || (s.via === "sql" && (s.writes!.includes(table) || s.reads!.includes(table))) || (s.via === "external" && s.system === q) || (svc && s.service === svc.id);
  if (!scopesHit.size && !calls.sites.some(sitePred)) return yield* new AtlasError({ message: `--to "${q}" matches no declaration, service, external system or table` });
  return { scopes: scopesHit, sites: sitePred };
});

const onPath = (n: TraceNode, scope: string) => { for (let p: TraceNode | undefined = n; p; p = p.parent) if (p.scope === scope) return true; return false; };
const shortId = (id: string) => (id.startsWith("external:") ? id.slice(9) : id.split("#")[1] ?? id);
const slug = (s: string) => s.toLowerCase().replace(/\(.*$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "flow";
const stripOut = ({ out, ...rest }: Step) => rest;
function merge(spans: Span[], gap: number) {
  const s = spans.filter(([a]) => a > 0).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of s) { const last = out.at(-1); if (last && a <= last[1] + gap) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  return out;
}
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
function describeVia(v: Via | undefined, through: string[] | undefined, nameOf: (id: string) => string) {
  const thr = through?.length ? `, through ${through.map(nameOf).join(" → ")}` : "";
  if (!v) return "";
  if (v.kind === "entry") return v.entry ? `entry point: ${v.entry!.kind} ${v.entry!.label}` : "start";
  if (v.kind === "service") return `\`${v.site!.text}\` on service ${shortId(v.service!)}, implemented by ${v.layer ? `layer ${shortId(v.layer)}` : "this code"}${v.alternatives ? ` (one of ${v.alternatives.length} implementations)` : ""} (${v.site!.file}:${v.site!.line})${thr}`;
  if (v.kind === "next") return `run next by ${v.system}, named by \`${v.site!.text}\` (${v.site!.file}:${v.site!.line})${thr}`;
  if (v.kind === "define") return `handed to ${v.system} by \`${v.site!.text}\` (${v.site!.file}:${v.site!.line}), which calls it later${thr}`;
  if (v.kind === "callback") return `called back by ${v.system} from \`${v.site!.text}\` (${v.site!.file}:${v.site!.line}), registered by ${v.registered!.map((r) => `\`${r.text}\` at ${r.file}:${r.line}`).join(", ")}${thr}`;
  if (v.kind === "dynamic") return `\`${v.site!.text}\` through interface ${v.iface}, ${v.candidates === 1 ? "whose only implementation in the repository is this" : `one of ${v.candidates} candidate implementations`} (${v.site!.file}:${v.site!.line})${thr}`;
  if (v.kind === "library") return `called later by ${v.system}, which \`${v.site!.text}\` hands it to (${v.site!.file}:${v.site!.line})`;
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
function render(segments: TraceNode[], start: Start, boundaries: { step: string; kind: string; note: string | undefined }[], omitted: { scope: string; at: string; why: string }[], all: StepRec[], steps: Step[], tree: unknown, choices: string[], nameOf: (id: string) => string) {
  const out = [`Flow from ${start.entry ? `${start.entry.kind} ${start.entry.label} (${start.entry.file}:${start.entry.line})` : start.scope}`];
  const walk = (n: TraceNode, ind: string): void => {
    const v = n.via?.kind === "service" ? `  [${shortId(n.via.service!)}.${n.via.member} → ${n.via.layer ? shortId(n.via.layer) : "impl"}]` : n.via?.kind === "callback" || n.via?.kind === "define" ? `  [callback from ${n.via.system}]` : n.via?.kind === "queue" ? `  [reads table ${n.via.table}]` : "";
    const c = n.via?.site?.cond ? `  (${condText(n.via.site.cond)})` : "";
    out.push(`${ind}${nameOf(n.scope)}  ${n.file}:${n.start}${v}${c}${n.hit ? "  ← target" : ""}`);
    for (const s of n.stops) if (s.kind !== "target") out.push(`${ind}  ■ ${stopText(s)}`);
    n.kids.forEach((k) => walk(k, ind + "  "));
  };
  if (tree) segments.forEach((r, i) => { if (i) out.push(r.via!.kind === "then" ? `  ⇣ then: ${r.via!.named}` : r.via!.kind === "library" ? `  ⇣ ${r.via!.system} calls back ${nameOf(r.scope)} (handed to it at ${r.via!.site!.file}:${r.via!.site!.line})` : `  ⇣ queue: ${r.via!.entry!.kind} ${r.via!.entry!.label} (${r.via!.entry!.file}:${r.via!.entry!.line}) reads table ${r.via!.table}`); walk(r, "  "); });
  else {
    for (const r of all) {
      const j = r.json!;
      out.push(`  ${r.branch ? "  ↳" : `${steps.indexOf(j) + 1}.`.padEnd(3)} ${j.id.padEnd(24)} ${j.path}:${j.lines.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(",")}  ${j.flow.via}${j.flow.when ? `; ${j.flow.when}` : ""}`);
      for (const s of j.flow.stops.filter((x) => !/^(queue|callback|dynamic|unresolved)/.test(x)).slice(0, 4)) out.push(`        ■ ${s}`);
      if (j.boundary) out.push(`        ⚑ ${j.boundary.kind}: ${j.boundary.note}`);
    }
    out.push("", "(--tree prints every traced hop; --json prints the skeleton)");
  }
  if (boundaries.length && tree) { out.push("", "Boundaries static tracing cannot cross (the writer must explain these):"); for (const b of boundaries) out.push(`  ${b.step}: ${b.kind}: ${b.note}`); }
  if (choices.length) { out.push("", "The path to --to takes these conditions as given; check each against the input, and name another branch with --via:"); for (const c of choices) out.push(`  ${c}`); }
  if (omitted.length) { out.push("", `Hops with stores or boundaries left out of the skeleton (${omitted.length}); raise --max or start a flow there:`); for (const o of omitted) out.push(`  ${o.scope} (${o.at}): ${o.why}`); }
  return out.join("\n");
}

export const writeFlow = (atlas: Atlas, r: Flow, opts: { out?: string }) => Effect.gen(function* () {
  const out = path.resolve(opts.out ?? atlas.content("..", "work", "flows", `${r.id}.json`));
  yield* writeJSON(out, r.walkthrough);
  return out;
});
