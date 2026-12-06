import path from "node:path";
import * as Effect from "effect/Effect";
import { loadLines, readText, writeJSON, type Atlas } from "../../core/io.ts";
import { readFact, readOptionalFact } from "../../facts/load.ts";
import { AtlasError } from "../../core/config.ts";
import { sample } from "../../core/text.ts";
import { type CallEntry, type Calls, type Cond, type Files, type Scope, type Site, type SiteVia, type Units, CONTRACT_DISPATCH_PREFIX, FUNCTION_PARAMETER_MEMBER, entryNamed, contradicts, tableName, type Bind } from "../../facts/schema.ts";
import { boundTargets, callTargets, findScopes, nearNameHint, paramTargets, scopeChain } from "../../facts/calls.ts";
import { pinsLines, type WalkthroughNode, type WalkthroughStep } from "./schema.ts";

interface Reader { e: CallEntry; at: string; hops: number }
type Stop =
  | { kind: "target"; site: Site }
  | { kind: "store"; site: SiteVia<"sql" | "external"> }
  | { kind: "external"; site: SiteVia<"external"> }
  | { kind: "unresolved"; site: SiteVia<"service">; note: string }
  | { kind: "dynamic"; site: SiteVia<"dynamic">; note: string }
  | { kind: "register"; site: SiteVia<"register">; note: string }
  | { kind: "callback"; site: SiteVia<"external" | "define" | "next">; note: string }
  | { kind: "queue"; site: SiteVia<"sql">; table: string; readers: Reader[]; note: string };
type Input = Record<string, string>;
type Root =
  | { kind: "entry"; entry: CallEntry | undefined }
  | { kind: "then"; entry: CallEntry | undefined; named: string }
  | { kind: "queue"; entry: CallEntry; site: SiteVia<"sql">; table: string; readAt: string; others: string[] }
  | { kind: "library"; site: SiteVia<"define">; others: string[] };
type Hop =
  | { kind: "call"; site: SiteVia<"call"> }
  | { kind: "service"; site: SiteVia<"service">; layer: string | undefined; alternatives: string[] | undefined }
  | { kind: "callback"; site: SiteVia<"external">; registered: SiteVia<"register">[] }
  | { kind: "dynamic"; site: SiteVia<"dynamic">; candidates: number }
  | { kind: "define"; site: SiteVia<"define">; input: Input | undefined }
  | { kind: "next"; site: SiteVia<"next">; input: Input | undefined };
type Via = Root | Hop;
interface Walk { visited: Map<string, TraceNode>; budget: number }
interface TraceNode<V extends Via = Via> {
  scope: string; file: string; start: number; end: number; via: V; cond: Cond | undefined; depth: number; kids: TraceNode<Hop>[]; stops: Stop[]; keys: Site[]; hit: boolean;
  repeats?: TraceNode; parent?: TraceNode | undefined; crossed?: { kind: "queue" | "library"; to: string }; through?: string[];
}
const systemOf = (s: Site) => {
  switch (s.via) {
    case "external": case "register": case "define": case "next": case "sql": return s.system;
    case "call": case "service": case "dynamic": return undefined;
    default: return s satisfies never;
  }
};
const viaSystem = (v: Via) => "site" in v ? systemOf(v.site) : undefined;
const isBound = (st: Stop): st is Extract<Stop, { kind: "queue" | "callback" | "dynamic" | "unresolved" }> => {
  switch (st.kind) {
    case "queue": case "callback": case "dynamic": case "unresolved": return true;
    case "target": case "store": case "external": case "register": return false;
    default: return st satisfies never;
  }
};
interface Start { scope: string; entry?: CallEntry | undefined }
type Span = [number, number];
interface StepRec { n: TraceNode; branch: boolean; parentStep: StepRec | null; hops: TraceNode[]; lead: TraceNode<Root> | undefined; json?: Step; into?: TraceNode }
interface Traced { flow: { scope: string; via: string; when?: string; calls: string[]; stops: string[]; hops?: string[] } }
type Branch = typeof WalkthroughNode.Encoded & Traced;
type Step = Omit<typeof WalkthroughStep.Encoded, "branches"> & Traced & { branches?: Branch[] };

const ERROR_BRANCH = new Set(["handler", "catch"]);
const ALTERNATIVE = new Set(["callback", "dynamic"]);
const BODY_LINES = 60;
const condRank = (c: Cond | undefined) => !c ? 0 : ERROR_BRANCH.has(c.kind) ? 3 : c.kind === "guard" ? 2 : 1;

interface FlowOpts { to?: string; via?: string; then?: string; max?: number; depth?: number; noCross?: boolean; id?: string; tree?: boolean }
export type Flow = Effect.Success<ReturnType<typeof flow>>;
export const flow = (atlas: Atlas, entryArg: string, opts: FlowOpts = {}) => Effect.gen(function* () {
  const calls = yield* readOptionalFact(atlas, "calls");
  if (!calls) return yield* new AtlasError({ message: "no facts/calls.json: call-level facts exist for TypeScript/JavaScript and Python; run `atlas analyze`, or trace this flow by hand with `atlas brief walkthrough`" });
  const units: Units = (yield* readOptionalFact(atlas, "units")) ?? { framework: "", services: [], layers: [], externals: [], uses: [] };
  const head = (yield* readText(atlas.facts("head.txt"))).trim();
  const owner = yield* readFact(atlas, "model-map");
  const route = {
    start: yield* resolveStart(calls, entryArg),
    then: yield* Effect.forEach(names(opts.then), (named) => Effect.map(resolveStart(calls, named), (s) => ({ ...s, named }))),
    target: opts.to ? yield* resolveTarget(calls, units, names(opts.to)) : null,
    via: yield* Effect.forEach(names(opts.via), (v) => { const xs = findScopes(calls, v); return xs.length ? Effect.succeed({ v, xs }) : Effect.fail(new AtlasError({ message: `--via "${v}" matches no declaration${nearNameHint(v, declared(calls))}` })); }),
  };
  const traced = trace(calls, units, yield* readFact(atlas, "files"), owner, head, entryArg, opts, route);
  if (traced.error !== undefined) return yield* new AtlasError({ message: traced.error });
  return traced.skeleton(yield* loadLines(atlas.at(head), traced.files));
});
const declared = (calls: Calls) => [...Object.values(calls.scopes).map((s) => s.name), ...calls.sites.flatMap((s) => s.via === "define" && s.name ? [s.name] : [])];
const names = (list = "") => list.split(",").map((x) => x.trim()).filter(Boolean);

interface Route { start: Start; then: (Start & { named: string })[]; target: Target | null; via: { v: string; xs: string[] }[] }
function trace(calls: Calls, units: Units, files: Files, owner: Record<string, string>, head: string, entryArg: string, opts: FlowOpts, { start, then, target, via: viaNamed }: Route) {
  const { scopes, sites, impls } = calls;
  const maxSteps = opts.max ?? 12, maxDepth = opts.depth ?? 16;

  const byScope = new Map<string, Site[]>(), children = new Map<string, Scope[]>(), order = new Map(sites.map((s, i) => [s, i]));
  for (const s of sites) (byScope.get(s.scope) ?? byScope.set(s.scope, []).get(s.scope)!).push(s);
  for (const sc of Object.values(scopes)) if (sc.parent) (children.get(sc.parent) ?? children.set(sc.parent, []).get(sc.parent)!).push(sc);
  const scopeOf = (id: string) => scopes[id] ?? (id.endsWith("#(top-level)") ? { id, file: id.split("#")[0], name: "(top-level)", start: 1, end: files[id.split("#")[0]]?.loc ?? 0 } : null);
  const ownSites = (id: string): Site[] => {
    const out = [...(byScope.get(id) ?? [])];
    for (const c of children.get(id) ?? []) if (c.inline) out.push(...ownSites(c.id));
    return out.sort((a, b) => condRank(a.cond) - condRank(b.cond) || order.get(a)! - order.get(b)!);
  };
  const servedFor = new Map<string, string>();
  for (const [key, members] of Object.entries(calls.ifaceImpls)) if (key.startsWith(CONTRACT_DISPATCH_PREFIX)) for (const xs of Object.values(members)) for (const x of xs) servedFor.set(x, key.slice(CONTRACT_DISPATCH_PREFIX.length));
  const implOf = new Map<string, { service: string; member: string }>();
  for (const [service, members] of Object.entries(impls)) for (const [member, xs] of Object.entries(members)) for (const x of xs) implOf.set(x, { service, member });
  const nameOf = (id: string) => { const im = implOf.get(id); return im ? `${shortId(im.service)}.${im.member}` : scopes[id]?.name ?? shortId(id); };
  const topOf = (id: string) => scopeChain(scopes, id).at(-1);
  const services = new Map(units.services.map((s) => [s.id, s]));
  const partOf = (id: string) => topOf(id) ?? id.split("#")[0];
  const lane = (p: string) => { const file = scopes[p]?.file ?? (files[p] ? p : undefined); return (file && owner[file]) ?? scopes[p]?.name ?? (file ? path.posix.basename(file) : shortId(p)); };
  const layerOf = new Map(units.layers.map((l) => [l.id, l]));
  const sqlSites = sites.filter((s) => s.via === "sql"), defineSites = sites.filter((s) => s.via === "define");
  const registrations = Map.groupBy(sites.filter((s) => s.via === "register"), (s) => s.bind);
  const namedBy = Map.groupBy(sites.filter((s) => s.via === "next"), (s) => s.to);
  const dispatchTargets = (s: SiteVia<"dynamic">) => s.dispatch.kind === "param" ? paramTargets(calls.binds, s.dispatch.param, s.member) : calls.ifaceImpls[s.dispatch.key]?.[s.member] ?? [];
  const targets = (s: Site): readonly string[] => {
    switch (s.via) {
      case "call": case "service": return callTargets(impls, s);
      case "next": return [s.to];
      case "dynamic": return dispatchTargets(s);
      case "define": case "register": return s.handlers;
      case "external": return s.bind ? (registrations.get(s.bind) ?? []).flatMap((r) => r.handlers) : [];
      case "sql": return [];
      default: return s satisfies never;
    }
  };
  const callers = new Map<string, Site[]>();
  for (const s of sites) for (const t of targets(s)) (callers.get(t) ?? callers.set(t, []).get(t)!).push(s);
  const entryScope = Map.groupBy(calls.entries, (e) => e.unit);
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

  const viaScopes = new Set(viaNamed.flatMap((x) => x.xs));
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
  const ruledOut = (h: string, input: Input | undefined) => !!input && !viaScopes.has(h) && !!namedBy.get(h)?.every((x) => contradicts(x.when ?? [], input));
  const throughVia = (n: TraceNode) => onPath(n, (scope) => viaScopes.has(scope));

  const nearness = (w: Walk, file: string) => { let n = 0; for (const v of w.visited.keys()) if (path.posix.dirname(scopeOf(v)?.file ?? "") === path.posix.dirname(file)) n++; return n; };
  const nearest = (w: Walk, ids: string[], from: TraceNode) => {
    return ids.map((id, i) => ({ id, i, passed: onPath(from, (scope) => id.startsWith(scope + ".")), n: nearness(w, scopeOf(id)?.file ?? "") })).sort((a, b) => +b.passed - +a.passed || b.n - a.n || a.i - b.i)[0];
  };
  const isHit = (scopeId: string) => !!target && (target.scopes.has(scopeId) || scopeChain(scopes, scopeId).some((x) => target.scopes.has(x)));
  const foldedInto = (to: string, node: TraceNode) => {
    for (let o = to; scopes[o]?.inline && scopes[o].parent;) { o = scopes[o].parent!; if (onPath(node, (scope) => scope === o)) return true; }
    return false;
  };
  const hop = <V extends Via>(scopeId: string, via: V, cond: Cond | undefined, depth: number, parent: TraceNode | undefined): TraceNode<V> => {
    const sc = scopeOf(scopeId);
    return { scope: scopeId, file: sc?.file!, start: sc?.start!, end: sc?.end!, via, cond, depth, kids: [], stops: [], keys: [], hit: isHit(scopeId), parent };
  };
  const visit = <V extends Via>(w: Walk, scopeId: string, via: V, cond: Cond | undefined, depth: number, range?: Span, parent?: TraceNode): TraceNode<V> => {
    const node = hop(scopeId, via, cond, depth, parent);
    w.visited.set(scopeId, node);
    if (!scopeOf(scopeId) || w.budget-- <= 0) return node;
    const repeat = (to: string, how: Hop, cond: Cond | undefined, first: TraceNode) => node.kids.push({ ...hop(to, how, cond, depth + 1, node), repeats: first });
    const follow = (to: string, how: Hop, cond: Cond | undefined) => {
      const first = w.visited.get(to);
      if (first) return repeat(to, how, cond, first);
      if (foldedInto(to, node) || depth >= maxDepth) return;
      node.kids.push(visit(w, to, how, cond, depth + 1, undefined, node));
    };
    const handed = via.kind === "call" || via.kind === "service" ? via.site : undefined;
    const chosenBinds = new Map<string, Bind>();
    const viaFirst = (ids: string[]) => [...ids].sort((a, b) => (leadsToVia.get(b) ?? 0) - (leadsToVia.get(a) ?? 0));
    const pref = (s: Site) => Math.max(0, ...targets(s).map((t) => leadsToVia.get(t) ?? 0));
    const served = (byScope.get(servedFor.get(scopeId) ?? "") ?? []).filter((s) => s.via === "dynamic");
    const own = ownSites(scopeId).filter((s) => !range || (range[0] <= s.line && s.line <= range[1]));
    for (const s of [...served, ...own.sort((a, b) => pref(b) - pref(a))]) {
      if (target?.sites(s)) { node.stops.push({ kind: "target", site: s }); node.hit = true; continue; }
      switch (s.via) {
        case "call":
          if (!scopeChain(scopes, scopeId).includes(s.to)) follow(s.to, { kind: "call", site: s }, s.cond);
          else if (s.ref && w.visited.has(s.to)) repeat(s.to, { kind: "call", site: s }, s.cond, w.visited.get(s.to)!);
          break;
        case "service": {
          const im = (impls[s.service]?.[s.member] ?? []).filter((x) => scopes[x]);
          if (im.length) for (const t of viaFirst(im)) follow(t, { kind: "service", site: s, layer: layerAbove(t), alternatives: im.length > 1 ? im : undefined }, s.cond);
          else {
            const providers = services.get(s.service)?.providedBy ?? [];
            node.stops.push({ kind: "unresolved", site: s, note: `\`${s.text}\` calls ${shortId(s.service)}.${s.member}; ${providers.length ? `it is provided by ${providers.map(shortId).join(", ")}, but no member named ${s.member} was found there (built dynamically, or by a library)` : "no layer in the repository provides it"}` });
          }
          break;
        }
        case "sql": node.stops.push({ kind: "store", site: s }); break;
        case "external": {
          node.stops.push(s.store ? { kind: "store", site: s } : { kind: "external", site: s });
          const regs = (s.bind && registrations.get(s.bind)) || [];
          const hs = [...new Set(targets(s))].filter((h) => !scopeChain(scopes, scopeId).includes(h));
          if (hs.length) {
            node.stops.push({ kind: "callback", site: s, note: `\`${s.text}\` hands control to ${s.system}, which calls back the handlers registered on the same client: ${regs.slice(0, 4).map((r) => `\`${r.text}\` → ${nameOf(r.handlers[0])} (${r.file}:${r.line})`).join(", ")}${regs.length > 4 ? ", …" : ""}; which one runs depends on the input` });
            for (const h of viaFirst(hs)) follow(h, { kind: "callback", site: s, registered: regs.filter((r) => r.handlers.includes(h)) }, { kind: "callback", test: s.text, line: s.line });
          }
          break;
        }
        case "dynamic": {
          const called = `\`${s.text}\` calls ${s.iface}${s.member === FUNCTION_PARAMETER_MEMBER ? "" : `.${s.member}`} (declared at ${s.decl})`;
          const guess: Cond = { kind: "dynamic", test: s.text, line: s.line };
          if (s.dispatch.kind === "param") {
            const { param } = s.dispatch;
            const all = calls.binds[param.fn], earlier = chosenBinds.get(param.fn);
            const passedHere = all.find((b) => onPath(node, (scope) => scope === b.scope));
            const toward = all.filter((b) => b.args.flatMap((a) => Object.values(a ?? {})).flatMap((v) => boundTargets(calls.binds, v)).some((x) => leadsToVia.has(x) || leadsToTarget.has(x)));
            const pool = toward.length ? toward : all;
            const b = earlier ?? passedHere ?? (pool.length > 1 ? pool[nearest(w, pool.map((x) => x.scope), node).i] : pool[0]);
            const guessed = !earlier && !passedHere && all.length > 1;
            chosenBinds.set(param.fn, b);
            const passed = b.args[param.i]?.[s.member], args = passed ? boundTargets(calls.binds, passed) : [];
            const arg = args.length > 1 ? nearest(w, args, node).id : args[0];
            node.stops.push({ kind: "dynamic", site: s, note: `${called}, which the call that built it binds; followed the call at ${b.file}:${b.line} (${all.length === 1 ? "the only one" : earlier ? "taken for another parameter" : passedHere ? "on this path" : toward.length ? `on the way to --to or --via, of ${all.length}` : `nearest the code this flow has run, of ${all.length}; name another with --via`}), which passes ${arg ? nameOf(arg) : "nothing the trace can follow here, such as an inline function"}` });
            if (arg) follow(arg, { kind: "dynamic", site: s, candidates: all.length }, guessed ? guess : s.cond);
          } else {
            const cand = (calls.ifaceImpls[s.dispatch.key]?.[s.member] ?? []).filter((x) => scopes[x]);
            const named = cand.filter((t) => leadsToVia.has(t));
            const pool = named.length ? named : cand;
            const near = pool.length > 1 ? nearest(w, pool, node) : null;
            const go = near ? [near.id] : pool;
            node.stops.push({ kind: "dynamic", site: s, note: `${called}, which is bound at runtime; ${!cand.length ? "nothing in the repository is bound to it" : cand.length === 1 ? `the only candidate in the repository, ${nameOf(cand[0])}, is followed` : `${cand.length} candidates (${cand.slice(0, 4).map(nameOf).join(", ")}); followed: ${go.map(nameOf).join(", ")}, ${near?.passed ? "passed in by the code on this path" : !near ? "on the way to --to or --via" : named.length ? "nearest the code this flow has run of those on the way to --to or --via" : "nearest the code this flow has run; name another with --via"}`}` });
            for (const t of go) follow(t, { kind: "dynamic", site: s, candidates: cand.length }, cand.length > 1 ? guess : s.cond);
          }
          break;
        }
        case "register": node.stops.push({ kind: "register", site: s, note: `\`${s.text}\` hands ${s.handlers.map(nameOf).join(", ")} to ${s.system}, which calls it later` }); break;
        case "define": {
          const input = handed?.input, out = s.handlers.filter((h) => ruledOut(h, input));
          node.stops.push({ kind: "callback", site: s, note: `\`${s.text}\` hands ${s.handlers.map(nameOf).join(", ")} to ${s.system}, which calls ${s.handlers.length > 1 ? "them later, each one going on to the function it names next" : "it later"}${handed && out.length ? `; the input at ${handed.file}:${handed.line} rules out ${out.map(nameOf).join(", ")}` : ""}${!out.length && s.handlers.length > 1 ? "; which one runs depends on the input" : ""}` });
          for (const h of viaFirst(s.handlers.filter((h) => !out.includes(h)))) follow(h, { kind: "define", site: s, input }, out.length || s.handlers.length < 2 ? s.cond : { kind: "callback", test: s.system, line: s.line });
          break;
        }
        case "next": {
          const input = via.kind === "define" || via.kind === "next" ? via.input : undefined;
          if (input && contradicts(s.when ?? [], input) && !viaScopes.has(s.to)) continue;
          node.stops.push({ kind: "callback", site: s, note: `\`${s.text}\` names ${nameOf(s.to)}; ${s.system} runs it next${s.with ? `, as \`{ ${s.with.join(", ")} }\` says` : ""}` });
          const decided = !!input && !!s.when?.length && s.when.every((g) => g.field in input);
          follow(s.to, { kind: "next", site: s, input }, decided ? undefined : s.cond);
          break;
        }
        default: s satisfies never;
      }
    }
    node.kids.sort((a, b) => order.get(a.via.site)! - order.get(b.via.site)!);
    node.stops.sort((a, b) => order.get(a.site)! - order.get(b.site)!);
    return node;
  };
  const layerAbove = (id: string) => scopeChain(scopes, id).find((x) => layerOf.has(x));
  const walkNodes = (n: TraceNode, f: (n: TraceNode) => void): void => { f(n); if (!n.hit) n.kids.forEach((k) => { if (!k.repeats) walkNodes(k, f); }); };
  const trace = (seen: Walk["visited"], scope: string, via: Root) => {
    const w: Walk = { visited: new Map(seen), budget: 800 };
    const entry = via.kind === "library" ? undefined : via.entry;
    return { tr: visit(w, scope, via, undefined, 0, entry && [entry.line, entry.end]), w };
  };

  const byReader = (w: Walk) => (x: Reader, y: Reader) => (leadsToVia.get(y.e.unit) ?? 0) - (leadsToVia.get(x.e.unit) ?? 0) || +(x.e.kind === "background") - +(y.e.kind === "background") || x.hops - y.hops || nearness(w, y.e.file) - nearness(w, x.e.file);
  const writers = new Map<string, Set<CallEntry>>();
  const writtenBy = (t: string) => writers.get(t) ?? writers.set(t, new Set(sqlSites.filter((s) => s.writes.includes(t)).flatMap((s) => entriesReaching(s).map(({ e }) => e)))).get(t)!;
  const annotateQueues = (w: Walk, root: TraceNode) => {
    const lastWrite = new Map<string, { n: TraceNode; site: SiteVia<"sql"> }>();
    for (const n of runOrder(root)) if (!n.hit) for (const st of does(n)) if (st.kind === "store" && st.site.via === "sql") for (const t of st.site.writes) lastWrite.set(t, { n: caller(n), site: st.site });
    for (const [t, { n, site }] of lastWrite) {
      const readers = sqlSites.filter((s) => s.from === t && s.ordered && !w.visited.has(s.scope) && !/migrat/i.test(s.scope))
        .flatMap((s) => entriesReaching(s).filter(({ e }) => e.unit !== root.scope && ["main", "worker", "process", "background"].includes(e.kind) && writtenBy(t).has(e)).map(({ e, hops }) => ({ e, hops, at: `${s.file}:${s.line}` })))
        .filter((r, i, a) => a.findIndex((x) => x.e.unit === r.e.unit) === i)
        .sort(byReader(w));
      if (readers.length) n.stops.push({ kind: "queue", table: t, site, readers, note: `writes table \`${t}\`, which ${readers.slice(0, 3).map((r) => `${r.e.kind} ${r.e.label} (reads at ${r.at})`).join(", ")} picks up later; static tracing cannot follow the row` });
    }
  };
  const conditional = (n: TraceNode) => { for (let p: TraceNode | undefined = n; p; p = p.parent) if (p.cond) return true; return false; };
  const hopEnd = (seg: TraceNode) => {
    const inOrder = runOrder(seg), picked = new Set(inOrder.flatMap((n) => does(n).flatMap((st) => st.site.via === "sql" && st.site.ordered && st.site.from ? [st.site.from] : [])));
    const acting = inOrder.filter((n) => does(n).some((st) => st.site.via === "sql" ? st.site.writes.some((t) => !picked.has(t)) : !!actsOn(st))), last = acting.findLast((n) => !conditional(n)) ?? acting.at(-1);
    return last ? caller(last) : seg;
  };
  const reached = (n: TraceNode): boolean => n.hit || n.kids.some((k) => !k.repeats && reached(k));
  const hops: TraceNode<Root>[][] = [];
  const crossed = new Set<string>(), crossedFrom = new Map<TraceNode<Root>, TraceNode>();
  const roots: { scope: string; via: Root }[] = [{ scope: start.scope, via: { kind: "entry", entry: start.entry } }, ...then.map((h) => ({ scope: h.scope, via: { kind: "then" as const, entry: h.entry, named: h.named } }))];
  for (const h of roots) {
  const { tr: root, w: rootWalk } = trace(new Map(), h.scope, h.via);
  let w = rootWalk;
  annotateQueues(w, root);
  const segs = [root];
  hops.push(segs);
  while (!opts.noCross) {
    const seg = segs.at(-1)!;
    if (reached(seg)) break;
    const viaOpen = [...viaScopes].some((v) => !w.visited.has(v));
    const rank = (scope: string) => viaOpen && leadsToVia.has(scope) ? 2 : leadsToTarget.has(scope) || isHit(scope) ? 1 : 0;
    const queues: { n: TraceNode; st: Extract<Stop, { kind: "queue" }> }[] = [];
    walkNodes(seg, (n) => { for (const st of n.stops) if (st.kind === "queue" && !crossed.has(st.table)) queues.push({ n, st }); });
    queues.sort((a, b) => +throughVia(b.n) - +throughVia(a.n) || byReader(w)(a.st.readers[0], b.st.readers[0]));
    const inOrder = runOrder(seg), always = queues.filter(({ n }) => !conditional(n));
    const end = target || viaScopes.size ? undefined : (always.length ? always : queues).toSorted((a, b) => inOrder.indexOf(a.n) - inOrder.indexOf(b.n)).at(-1);
    const handedTo = new Map<string, TraceNode>();
    const calledBack = viaSystem(seg.via);
    if (calledBack) handedTo.set(calledBack, seg);
    for (const n of runOrder(seg)) for (const st of does(n)) { const sys = systemOf(st.site); if (sys) handedTo.set(sys, caller(n)); }
    const defined = defineSites.filter((d) => handedTo.has(d.system));
    const seen = w.visited;
    const tries: { n: TraceNode; scope: string; crossing: NonNullable<TraceNode["crossed"]>; via: Root }[] = [
      ...queues.filter((q) => !end || q === end).flatMap(({ n, st }) => st.readers.map((r) => ({ n, scope: r.e.unit, crossing: { kind: "queue" as const, to: st.table }, via: { kind: "queue" as const, table: st.table, entry: r.e, site: st.site, readAt: r.at, others: st.readers.filter((x) => x !== r).map((x) => `${x.e.kind} ${x.e.label}`) } }))),
      ...defined.flatMap((d) => d.handlers.filter((h) => !seen.has(h) && rank(h)).map((h) => ({ n: handedTo.get(d.system)!, scope: h, crossing: { kind: "library" as const, to: d.system }, via: { kind: "library" as const, site: d, others: defined.filter((x) => x.system === d.system && x !== d).map((x) => x.name ?? nameOf(x.scope)) } }))),
    ].filter((t) => h === roots.at(-1) || rank(t.scope)).sort((a, b) => rank(b.scope) - rank(a.scope)).slice(0, target ? 8 : 1).filter((t, _, all) => rank(all[0].scope) < 2 || t === all[0]);
    let pick: { t: (typeof tries)[number]; tr: TraceNode<Root>; w: Walk } | null = null;
    for (const t of tries) {
      const traced = trace(seen, t.scope, t.via);
      if (!pick || reached(traced.tr)) pick = { t, ...traced };
      if (reached(traced.tr)) break;
    }
    if (!pick) break;
    w = pick.w;
    if (pick.t.crossing.kind === "queue") crossed.add(pick.t.crossing.to);
    pick.t.n.crossed = pick.t.crossing;
    crossedFrom.set(pick.tr, pick.t.n);
    annotateQueues(w, pick.tr);
    segs.push(pick.tr);
  }
  }
  const segments = hops.flat();
  const leafWorthShowing = (n: TraceNode) => n.depth === 1 && !n.kids.length && n.via.kind === "call" && !n.via.site.ref && /^[a-z]/.test(shortId(n.scope).split(".").pop()!);
  const callersInTrace = new Map<string, Set<string>>(), acting = new Set<string>();
  segments.forEach((seg) => walkNodes(seg, (n) => {
    if (n.stops.some(actsOn)) acting.add(n.scope);
    for (const to of n.kids.map((k) => k.scope)) (callersInTrace.get(to) ?? callersInTrace.set(to, new Set()).get(to)!).add(n.scope);
  }));
  for (const q = [...acting]; q.length;) for (const up of callersInTrace.get(q.pop()!) ?? []) if (!acting.has(up)) { acting.add(up); q.push(up); }
  const runtimeBound = (n: TraceNode) => !!n.parent && !n.repeats && !n.cond && n.via.kind === "dynamic";
  const gate = (n: TraceNode) => !!n.parent && !n.repeats && "site" in n.via && !!n.via.site.decides;
  const keep = (n: TraceNode, segRoot: TraceNode): boolean => {
    if (n.repeats) return n.via.kind !== "call" || acting.has(n.scope) || reached(n.repeats);
    if (n.hit) return true;
    n.kids = n.kids.filter((k) => keep(k, segRoot));
    if (n === segRoot || viaScopes.has(n.scope) || gate(n) || runtimeBound(n)) return true;
    const walked = n.kids.some((k) => !k.repeats);
    if (target) return n.hit || !!n.crossed || walked || acting.has(n.scope);
    return n.hit || !!n.crossed || walked || n.stops.length > 0 || leafWorthShowing(n);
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
      ...defineSites.flatMap((d) => d.handlers.filter((h) => dist.has(h)).map((h) => `${nameOf(h)}, which ${d.system} calls back (${d.file}:${d.line})`)),
    ];
    return `nothing traced leads there${from.length ? `; it is reached from ${from.slice(0, 3).join(", ")}` : ""}`;
  };
  const unreached = viaNamed.filter(({ xs }) => !xs.some((x) => traced.has(x)));
  if (unreached.length) return { error: `--via ${unreached.map(({ v }) => `"${v}"`).join(", ")}: no traced path from ${entryArg} reaches it; ${deadEnd(unreached.flatMap(({ xs }) => xs))}` };
  segments.forEach((s) => keep(s, s));
  segments.forEach((seg) => walkNodes(seg, (n) => {
    n.keys = [...n.kids.map((k) => k.via.site), ...n.stops.map((s) => s.site)].sort((a, b) => order.get(a)! - order.get(b)!).filter((s, i, a) => a.findIndex((x) => x.line === s.line && x.text === s.text) === i);
  }));
  const entryEnds = target?.ends.filter((x) => calls.entries.some((e) => x.scopes.has(e.unit))).map((x) => x.q) ?? [];
  if (target && !segments.some(reached)) return { error: entryEnds.length
    ? `${entryEnds.join(", ")} ${entryEnds.length > 1 ? "are entry points" : "is an entry point"} that nothing traced from ${entryArg} calls; when something outside the code hands over to it, such as a browser, a person or a scheduler, name it with --then`
    : `no traced path from ${entryArg} reaches ${target.ends.map((x) => x.q).join(" or ")}; ${deadEnd(targetSeeds)} (calls, services, callbacks${opts.noCross ? "" : " and queues"}; try a larger --depth, or \`atlas query path\`)` };

  const onlyHandsToLibrary = (n: TraceNode) => !!n.parent && !n.hit && !n.crossed && !viaScopes.has(n.scope) && !n.stops.some(actsOn) && n.kids.length > 0 && n.kids.every((k) => k.via.kind === "define" || k.via.kind === "next");
  const cands: TraceNode[] = [];
  segments.forEach((s) => walkNodes(s, (n) => { if (!onlyHandsToLibrary(n)) cands.push(n); }));
  const spine = new Set<TraceNode>(), ended = new Set<TraceNode>();
  for (const seg of segments) {
    const hits: TraceNode[] = [], ends: TraceNode[] = [];
    walkNodes(seg, (n) => { if (n.hit) hits.push(n); else if (n.crossed || viaScopes.has(n.scope)) ends.push(n); });
    const viaHits = hits.filter(throughVia), hit = viaHits.length ? viaHits : hits;
    const lookups = hit.filter((n) => n.stops.every((st) => st.kind !== "target" || (st.site.via === "sql" && !st.site.writes.length)));
    ends.push(...(lookups.length < hit.length ? hit.filter((n) => !lookups.includes(n)) : hit));
    if (!ends.length) { const end = hopEnd(seg); ends.push(end); if (end !== seg) ended.add(seg); }
    const toGoal = new Set<string>();
    for (const n of ends) for (let p: TraceNode | undefined = n; p; p = p.parent) { spine.add(p); toGoal.add(p.scope); }
    walkNodes(seg, (n) => {
      if (!n.kids.some((k) => k.repeats && toGoal.has(k.repeats.scope) && acts(k))) return;
      const route: TraceNode[] = [];
      for (let p: TraceNode | undefined = n; p && !spine.has(p); p = p.parent) route.push(p);
      if (!route.at(-1)?.cond) route.forEach((p) => spine.add(p));
    });
  }
  const ahead = (n: TraceNode) => [...n.kids.filter((k) => spine.has(k)).map((k) => k.via.site), ...n.stops.filter((s) => s.kind === "target").map((s) => s.site)];
  const choices = new Set<string>();
  const spineScopes = new Set([...spine].map((n) => n.scope));
  for (const seg of segments) walkNodes(seg, (n) => {
    if (!spine.has(n)) return;
    if (n.cond && "site" in n.via) choices.add(`${nameOf(n.scope)}, ${condText(n.cond)} of ${n.via.site.file}`);
    for (const s of ahead(n)) for (const g of s.unless ?? []) choices.add(`${nameOf(n.scope)}, when not ${g.test}, which returns early (line ${g.line}) of ${s.file}`);
    const others = [...callersInTrace.get(n.scope) ?? []].filter((c) => !spineScopes.has(c));
    if (n.parent && others.length) choices.add(`${nameOf(n.scope)}, reached from ${nameOf(n.parent.scope)}; the trace also reaches it from ${others.slice(0, 3).map(nameOf).join(", ")}`);
    if (n.via.kind === "library" && n.via.others.length) choices.add(`${nameOf(n.scope)}, the one of ${n.via.others.length + 1} definitions handed to ${n.via.site.system} that leads to --to or --via; ${n.via.site.system} decides which it runs (also ${sample(n.via.others, 4)})`);
  });
  const score = (n: TraceNode) => {
    return n.depth * 2 + condRank(n.cond) - (n.stops.some((s) => isBound(s) || s.kind === "store") ? 1 : 0);
  };
  const reachedStops = (n: TraceNode): Stop[] => [...n.stops, ...n.kids.filter((k) => !k.repeats).flatMap(reachedStops)];
  const onlyLooksUp = (n: TraceNode) => { const st = reachedStops(n); return st.length > 0 && st.every((s) => !handOff(s) && (s.kind === "dynamic" || !isBound(s))); };
  const beside = [...spine].flatMap((n) => n.kids.filter((k) => gate(k) || runtimeBound(k)));
  const chosen = new Set<TraceNode>([...[...spine].filter((n) => !onlyHandsToLibrary(n)), ...beside]), shown = new Set([...spine, ...beside].map((n) => n.scope));
  let room = Math.max(3, maxSteps);
  const idle = (n: TraceNode) => !reachedStops(n).length;
  for (const [n] of cands.map((n, i) => [n, i] as const).sort((a, b) => +idle(a[0]) - +idle(b[0]) || score(a[0]) - score(b[0]) || a[1] - b[1])) {
    if (room > 0 && !shown.has(n.scope) && !onlyLooksUp(n)) { chosen.add(n); shown.add(n.scope); room--; }
  }
  const unitOf = (n: TraceNode): string => {
    if (!n.parent) return partOf(n.scope);
    switch (n.via.kind) {
      case "callback": case "dynamic": return partOf(n.scope);
      case "service": return n.via.layer ?? topOf(n.scope) ?? n.via.site.service;
      case "define": return partOf(n.via.site.scope);
      case "call": case "next": return topOf(n.scope) === topOf(n.parent.scope) ? unitOf(n.parent) : partOf(n.scope);
      case "entry": case "then": case "queue": case "library": return unitOf(n.parent);
      default: return n.via satisfies never;
    }
  };
  const fromOf = (n: TraceNode) => n.via.kind === "queue" ? n.via.table : viaSystem(n.via) ?? (n.parent ? unitOf(n.parent) : undefined);
  const pastReturn = (n: TraceNode, s: Site) => n.kids.some((k) => spine.has(k) && k.cond?.kind === "guard" && !!s.unless?.some((g) => g.line === k.cond!.line));
  const handOffs = (n: TraceNode, name: (x: string) => string = (x) => x) => [...ran(n).map((s) => ({ at: s.site, site: s.site, passed: unlessCount(s.site), to: handOff(s) })), ...folded(n).flatMap((k) => passing(k, unlessCount(k.via.site)).map((h) => ({ at: k.via.site, site: h.s.site, passed: h.passed, to: handOff(h.s) })))]
    .flatMap((h) => h.to && name(h.to) !== name(fromOf(n) ?? "") ? [{ ...h, to: name(h.to) }] : []);
  const handing = (n: TraceNode, from: string | undefined): { to: string; into?: TraceNode } => {
    const own = lane(unitOf(n));
    if (n.crossed?.kind === "queue") return { to: n.crossed.to };
    if (own !== from) return { to: own };
    const calls = n.kids.filter((k) => (!k.cond || spine.has(k)) && !pastReturn(n, k.via.site) && (chosen.has(k) || below(k))).map((k) => ({ at: k.via.site, site: k.via.site, passed: unlessCount(k.via.site), into: stepIn(k), to: lane(unitOf(stepIn(k))) })).filter((c) => c.to !== own && (branches.has(c.into) || !!handing(c.into, c.to).to));
    const next = [...handOffs(n, lane).map((h) => ({ ...h, into: undefined })), ...calls].sort((a, b) => a.passed - b.passed || order.get(a.at)! - order.get(b.at)! || order.get(a.site)! - order.get(b.site)!)[0];
    return next ?? { to: "" };
  };
  const below = (n: TraceNode): boolean => n.kids.some((k) => chosen.has(k) || below(k));
  const stepIn = (n: TraceNode): TraceNode => chosen.has(n) ? n : stepIn(n.kids.find((k) => chosen.has(k) || below(k))!);
  const folded = (n: TraceNode) => n.kids.filter((k) => !k.cond && !chosen.has(k) && !below(k) && !pastReturn(n, k.via.site));
  const ran = (n: TraceNode) => n.stops.filter((s) => !pastReturn(n, s.site));
  const unlessCount = (s: Site) => s.unless?.length ?? 0;
  const passing = (n: TraceNode, passed: number): { s: Stop; passed: number }[] => {
    if (n.repeats) return acts(n) ? passing(n.repeats, passed) : [];
    return [...ran(n).map((s) => ({ s, passed: passed + unlessCount(s.site) })), ...folded(n).flatMap((k) => passing(k, passed + unlessCount(k.via.site)))];
  };
  const foldedStops = (n: TraceNode) => passing(n, 0).map((h) => h.s);
  const goal = (n: TraceNode) => n.hit || !!n.crossed || viaScopes.has(n.scope);
  const onward = (n: TraceNode) => n.kids.filter((k) => chosen.has(k) || below(k));
  const stepAbove = (n: TraceNode) => { for (let p = n.parent; p; p = p.parent) if (chosen.has(p)) return true; return false; };
  const passesOn = (n: TraceNode) => {
    const kept = onward(n), [next, ...more] = kept.filter((k) => spine.has(k) || !k.cond);
    const registers = (n.via.kind === "entry" || n.via.kind === "then") && (next?.via.kind === "define" || (!!n.via.entry && (n.via.entry.line > n.start || n.via.entry.end < n.end)));
    const entered = registers || n.via.kind === "queue" || n.via.kind === "library" || n.via.kind === "call" || n.via.kind === "service";
    return entered && !goal(n) && !!next && !more.length && !next.via.site.unless?.length
      && (kept.length === 1 || stepAbove(n))
      && n.keys.every((s) => kept.some((k) => s.line === k.via.site.line && s.text === k.via.site.text));
  };
  const writesOut = (n: TraceNode): boolean => n.stops.some(writes) || n.kids.some((k) => !k.cond && !k.repeats && writesOut(k));
  const branchOff = (n: TraceNode) => {
    let off = n;
    while (off.parent && !spine.has(off.parent) && !off.cond) off = off.parent;
    return off;
  };
  const pathGoesOn = (off: TraceNode) => {
    const via = off.via, kids = off.parent?.kids ?? [], at = kids.findIndex((k) => k === off);
    if (!("site" in via)) return false;
    return kids.some((k, i) => spine.has(k) && (order.get(k.via.site)! > order.get(via.site)! || (k.via.site === via.site && via.kind === "define" && i > at)));
  };
  const wrapsPath = ({ via, parent }: TraceNode) => "site" in via && !!parent?.kids.some((k) => spine.has(k) && "passedTo" in k.via.site && k.via.site.scope === via.site.scope && k.via.site.passedTo?.line === via.site.line && k.via.site.passedTo.text === via.site.text);
  const sideStep = (n: TraceNode) => {
    if (target) { const off = branchOff(n); return !off.cond && pathGoesOn(off) && (writesOut(n) || runtimeBound(n)); }
    const off = branchOff(n);
    return n.cond ? ALTERNATIVE.has(n.cond.kind) && below(n) : pathGoesOn(off) || (!ended.has(rootOf(n)) && !wrapsPath(off));
  };
  segments.forEach((seg) => walkNodes(seg, (n) => { if (chosen.has(n) && passesOn(n)) chosen.delete(n); }));
  const all: StepRec[] = [];
  const emit = (n: TraceNode, parentStep: StepRec | null, branchRec: StepRec | null, through: string[], lead: TraceNode<Root> | undefined): void => {
    const end = goal(n) || n.stops.some(isBound);
    const loop = !branchRec && !!parentStep && !end && fromOf(n) === unitOf(n) && !handOffs(n).length;
    const branch = !!parentStep && (loop || !!gate(n) || (!spine.has(n) && !sideStep(n)));
    if (!chosen.has(n) || (loop && below(n))) { n.kids.forEach((k) => emit(k, parentStep, branchRec, [...through, n.scope], lead ?? (n.parent ? undefined : n as TraceNode<Root>))); return; }
    n.through = through;
    if (branchRec) { branchRec.hops.push(n); n.kids.forEach((k) => emit(k, parentStep, branchRec, [], undefined)); return; }
    const rec: StepRec = { n, branch, parentStep, hops: [], lead };
    all.push(rec);
    n.kids.forEach((k) => emit(k, branch ? parentStep : rec, branch ? rec : null, [], undefined));
  };
  for (const segs of hops) {
    const parts = segs.map((seg) => { const from = all.length; emit(seg, null, null, [], undefined); return all.splice(from).sort((a, b) => laterOf(a.n) - laterOf(b.n)); });
    const place = (i: number): StepRec[] => {
      if (i === segs.length - 1) return parts[i];
      const runs = laterOf(crossedFrom.get(segs[i + 1])!), handedAt = (n: TraceNode): TraceNode => n.parent && laterOf(n.parent) > runs ? handedAt(n.parent) : n;
      const passesVia = (n: TraceNode): boolean => viaScopes.has(n.scope) || n.kids.some((k) => !k.repeats && passesVia(k));
      const first = (r: StepRec) => laterOf(r.n) <= runs || passesVia(handedAt(r.n));
      return [...parts[i].filter(first), ...place(i + 1), ...parts[i].filter((r) => !first(r))];
    };
    all.push(...place(0));
  }
  const handover = new Map<TraceNode, string>(hops.slice(1).flatMap((h, i) => {
    const end = hops[i].flatMap(runOrder).flatMap((n) => n.stops).find((st) => st.kind === "target"), to = end && siteActs(end.site);
    return to ? [[h[0], to]] : [];
  }));
  const asStep = new Set(all.map((r) => r.n)), branches = new Set(all.filter((r) => r.branch).map((r) => r.n));
  const stepUnder = (n: TraceNode): boolean => asStep.has(n) || n.kids.some(stepUnder);
  const boundsOf = (r: StepRec) => {
    const n = r.n, bounds = [];
    for (let p = n; p.parent && (p === n || !asStep.has(p)); p = p.parent) {
      const via = p.via;
      const s = "site" in via ? p.parent.stops.filter(isBound).find((s) => s.site === via.site) : undefined;
      if (s) bounds.unshift(s);
    }
    const hops = (s: Stop) => n.kids.filter((k) => k.via.site === s.site);
    bounds.push(...n.stops.filter(isBound).filter((s) => !hops(s).some(stepUnder) && (hops(s).length > 0 || s.kind !== "dynamic")));
    return bounds.length ? { kind: bounds.at(-1)!.kind, note: [...new Set(bounds.map((s) => s.note))].join("; then ") } : undefined;
  };
  const definedFor = new Set<string>();
  segments.forEach((seg) => walkNodes(seg, (n) => { for (const st of n.stops) if (st.site.via === "define") definedFor.add(st.site.system); }));
  const short = hops.slice(0, -1).filter((h) => !h.some(reached)).map((h) => ({
    from: h[0].via.kind === "then" ? h[0].via.named : entryArg,
    calls: [...new Set(h.flatMap(runOrder).flatMap((n) => n.stops.flatMap((s) => writtenTo(s.site))))],
  }));
  const writesReached = (from: readonly string[]) => {
    const seen = new Set(from), q = [...from], out = new Set<string>();
    while (q.length && seen.size < 3000) for (const s of ownSites(q.shift()!)) {
      for (const x of writtenTo(s)) out.add(x);
      for (const t of targets(s)) if (!seen.has(t)) { seen.add(t); q.push(t); }
    }
    return [...out];
  };
  const later = target && !short.length ? [] : [...definedFor].flatMap((system) => {
    const defs = [...Map.groupBy(defineSites.filter((d) => d.system === system && !d.handlers.some((h) => traced.has(h))), (d) => d.name ?? nameOf(d.handlers[0]))]
      .map(([name, ds]) => ({ name, ends: writesReached(ds.flatMap((d) => d.handlers)).filter((x) => x !== system) }));
    const quiet = defs.filter((d) => !d.ends.length).map((d) => d.name);
    return defs.length ? [`${system} runs ${defs.length} more definitions handed to it later, which it or a model picks at runtime and nothing here calls${target ? "; none of them leads to --to" : ""}. The tables and outside routes each one reaches:\n${defs.filter((d) => d.ends.length).map((d) => `  ${d.name}: ${sample(d.ends, 8)}`).join("\n")}${quiet.length ? `\n  (none: ${quiet.join(", ")})` : ""}`] : [];
  });
  const omitted = cands.filter((n) => !chosen.has(n) && !!n.parent && chosen.has(n.parent) && n.stops.some((s) => isBound(s) || s.kind === "store")).slice(0, 15)
    .map((n) => ({ scope: n.scope, at: `${n.file}:${n.start}`, why: `not in the skeleton (--max ${maxSteps}): ${n.stops.filter((s) => s.kind !== "target").map((s) => s.kind).filter((k, i, a) => a.indexOf(k) === i).join(", ")}` }));

  const skeleton = (read: (f: string) => string[] | null) => {
  const kebab = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replace(/^-|-$/g, "");
  const baseOf = (scope: string) => kebab(scope.split("#")[1].split(".").pop()!.replace(/@\d+$/, "")) || "step";
  const sharedBases = Map.groupBy(Object.keys(scopes), baseOf);
  const ids = new Set<string>();
  const idFor = (r: StepRec) => {
    const base = baseOf(r.n.scope), file = kebab(path.posix.basename(r.n.file).replace(/\.\w+$/, ""));
    const named = (sharedBases.get(base)?.length ?? 0) > 1 && file !== base ? `${file}-${base}` : base;
    let id = named, i = 2;
    while (ids.has(id)) id = `${named}-${i++}`;
    ids.add(id);
    return id;
  };
  const node = (r: StepRec): Step => {
    const n = r.n;
    const L = read(n.file) ?? [];
    const ent = n.via.kind === "entry" || n.via.kind === "then" || n.via.kind === "queue" ? n.via.entry : undefined;
    const [first, last] = ent ? [ent.line, ent.end] : [n.start, n.end];
    const handedOver = n.stops.flatMap((s) => s.site.via === "register" || s.site.via === "define" ? s.site.handlers : []).map((h) => scopes[h]).filter((h) => h?.file === n.file).map((h): Span => [h.start, h.start]);
    const next = new Set<Site>(onward(n).map((k) => k.via.site));
    const ranked = n.keys.filter((s) => !pastReturn(n, s)).toSorted((a, b) => +!next.has(a) - +!next.has(b) || +!writtenTo(a).length - +!writtenTo(b).length || condRank(a.cond) - condRank(b.cond));
    const keyed = ranked.filter((s) => s.file === n.file).slice(0, 5).map((s): Span => [s.line, Math.min(s.end, s.line + 6)]);
    const passed = ahead(n).flatMap((s) => s.unless ?? []).map((g): Span => [g.line, Math.min(g.end, g.line + 3)]);
    const marks = [...handedOver, ...keyed, ...passed], reach = Math.max(first, ...marks.map(([, b]) => b));
    const firstMark = Math.min(reach, ...marks.map(([a]) => a));
    const naming = n.stops.flatMap(({ site }): Span[] => site.via === "next" && site.constant ? [[site.constant.line, Math.min(site.constant.end, site.constant.line + 6)]] : []);
    const body: Span[] = last - first < BODY_LINES ? [[first, last]] : merge([[first, first + 2], ...(reach - firstMark < BODY_LINES ? [[firstMark, reach]] satisfies Span[] : marks)], 12);
    const lines = merge([...body, ...naming], 0);
    const expect: string[] = [];
    for (const s of [...(ent ? [{ line: ent.line, text: ent.label.split("(")[0].split(" ")[0] }] : []), ...ranked]) {
      const x = expectFor(s, L, lines);
      if (x && !expect.some((e) => e.includes(x) || x.includes(e))) expect.push(x);
      if (expect.length >= 3) break;
    }
    const anyShown = !expect.length && expectFor({ line: lines[0][0], end: lines.at(-1)![1], text: "" }, L, lines);
    if (anyShown) expect.push(anyShown);
    const rootBound = (v: Via) => v.kind === "then"
      ? { kind: "handoff", note: `nothing traced reaches ${v.named} from the step before; it was named with --then, so explain what hands control over here (another process, a scheduler, a person, an outside system)` }
      : v.kind === "library"
      ? { kind: "callback", note: `nothing in the code calls this from the step before: ${v.site.system} runs it later, as a definition handed to it at ${v.site.file}:${v.site.line}${v.others.length ? `, one of ${v.others.length + 1} (also ${sample(v.others, 4)})` : ""}` }
      : v.kind === "queue"
      ? { kind: "queue", note: `picks up rows of table \`${v.table}\` written at ${v.site.file}:${v.site.line}, reading them at ${v.readAt}; nothing in the code calls this from the step before${v.others.length ? `, and other readers exist (${v.others.slice(0, 3).join(", ")})` : ""}` }
      : undefined;
    const own = rootBound(n.via), parts = own ? [own] : [r.lead && rootBound(r.lead.via), boundsOf(r)].filter((b) => !!b);
    const bound = parts.length ? { kind: parts[0].kind, note: parts.map((b) => b.note).join("; then ") } : undefined;
    const handedBy = r.lead ? viaSystem(n.via) ?? fromOf(r.lead) : r.parentStep && n.via.kind !== "queue" && !viaSystem(n.via) ? unitOf(r.parentStep.n) : fromOf(n);
    const from = r.parentStep?.into === n ? r.parentStep.json!.to : handedBy ? lane(handedBy) : handover.get(r.lead ?? n);
    const arrow = r.branch ? undefined : handing(n, from);
    r.into = arrow?.into;
    const sc = scopeOf(n.scope);
    const out: Step = {
      id: idFor(r),
      label: "",
      sub: `${path.posix.basename(n.file)} · ${nameOf(n.scope)}`,
      ...(arrow ? { ...(from ? { from } : {}), to: arrow.to } : {}),
      code: [{ path: n.file, lines, expect }],
      text: "",
      ...(r.branch ? {} : { out: "" }),
      ...(bound ? { boundary: { kind: bound.kind, note: bound.note ?? "" } } : {}),
      flow: {
        scope: n.scope,
        via: describeVia(n.via, n.through, nameOf),
        ...(n.cond ? { when: condText(n.cond) } : {}),
        calls: n.keys.map((s) => `${s.file}:${s.line} ${s.text}`),
        stops: foldedStops(n).map(stopText),
        ...(r.hops.length ? { hops: r.hops.map((h) => `${h.scope} (${h.file}:${h.start})`) } : {}),
      },
    };
    return out;
  };
  for (const r of all) r.json = node(r);
  for (const r of all) {
    const callee = () => all.find((x) => x.parentStep === r && !x.branch);
    for (let next = callee(); !r.branch && r.json!.to === "" && next; next = callee()) {
      r.json = joined(r.json!, next.json!);
      all.splice(all.indexOf(next), 1);
      for (const x of all) if (x.parentStep === next) x.parentStep = r;
    }
  }
  const steps: Step[] = [];
  for (const r of all) {
    if (r.branch) (r.parentStep!.json!.branches ??= []).push(stripOut(r.json!));
    else steps.push(r.json!);
  }
  const boundaries = all.filter((r) => r.json!.boundary).map((r) => ({ step: r.json!.id, ...r.json!.boundary!, at: r.json!.code[0].path + ":" + r.json!.code[0].lines[0][0] }));
  const id = opts.id ?? slug(start.entry?.label ?? start.scope.split("#")[1]);
  const wt = {
    label: "",
    title: "",
    sub: "",
    background: [],
    intuition: [],
    omits: "",
    steps,
    quiz: [],
    flow: {
      generated: `atlas flow ${JSON.stringify(entryArg)}${Object.entries({ id: opts.id, to: opts.to, via: opts.via, then: opts.then, max: opts.max, depth: opts.depth }).map(([f, v]) => v === undefined ? "" : ` --${f} ${JSON.stringify(v)}`).join("")}${opts.noCross ? " --no-cross" : ""} at ${head.slice(0, 8)}`,
      entry: start.entry ? `${start.entry.kind} ${start.entry.label} (${start.entry.file}:${start.entry.line})` : start.scope,
      ...(opts.to ? { to: opts.to } : {}),
      choices: [...choices],
      boundaries,
      omitted,
      note: "Derived from facts/calls.json. Fill in every empty label, text and out, the title, sub, background, intuition, omits and quiz; explain each step with a boundary. Keep code unless the code says otherwise; delete the flow fields when done.",
    },
  };
  return { id, walkthrough: wt, boundaries, text: render(segments, start, boundaries, omitted, steps, opts.tree, [...choices], later, short, nameOf) };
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
  return yield* new AtlasError({ message: `no entry point or declaration matches "${q}"${nearNameHint(q, [...es.map((e) => e.label), ...declared(calls)])}; see \`atlas query entries\`` });
});
type Target = Effect.Success<ReturnType<typeof resolveTarget>>;
const resolveTarget = (calls: Calls, units: Units, qs: string[]) => Effect.map(Effect.forEach(qs, (q) => resolveEnd(calls, units, q)), (ends) => ({
  ends,
  scopes: new Set(ends.flatMap((e) => [...e.scopes])),
  sites: (s: Site) => ends.some((e) => e.sites(s)),
}));
const resolveEnd = (calls: Calls, units: Units, q: string) => Effect.gen(function* () {
  const ext = units.externals.find((x) => x.name === q || x.name.split(".").pop() === q);
  const scopesHit = new Set([...findScopes(calls, q), ...calls.entries.filter((e) => entryNamed(e, q)).map((e) => e.unit)]);
  const svc = units.services.find((s) => s.name === q || s.id === q);
  if (svc) for (const ims of Object.values(calls.impls[svc.id] ?? {})) for (const i of ims) scopesHit.add(i);
  const call = (s: Site) => s.via !== "call" && (s.text === q || s.text.endsWith("." + q));
  const service = (s: Site) => s.via === "service" ? s.service : undefined;
  const inCode = (s: Site) => call(s) || (!!ext && (service(s) === `external:${ext.name}` || systemOf(s) === ext.name)) || (s.via === "external" && (s.system === q || !!s.routes?.includes(q))) || (!!svc && service(s) === svc.id);
  const table = tableName(q.replace(/^table:/, ""));
  const touchesTable = (s: Site) => s.via === "sql" && (s.writes.includes(table) || s.reads.includes(table));
  const sitePred = scopesHit.size || calls.sites.some(inCode) ? inCode : touchesTable;
  if (!scopesHit.size && !calls.sites.some(sitePred)) {
    const outside = calls.sites.flatMap((s) => s.via === "sql" ? [...s.writes, ...s.reads] : s.via === "external" ? [s.system, ...s.routes ?? []] : []);
    return yield* new AtlasError({ message: `--to "${q}" matches no declaration, service, external system, outside route or table${nearNameHint(q, [...declared(calls), ...calls.entries.map((e) => e.label), ...units.services.map((s) => s.name), ...units.externals.map((x) => x.name), ...outside])}` });
  }
  return { q, scopes: scopesHit, sites: sitePred };
});

const writtenTo = (s: Site): readonly string[] => s.via === "sql" ? s.writes : s.via === "external" && !s.lookup ? s.routes ?? [s.system] : [];
const apiOf = (s: SiteVia<"external">) => !s.api ? s.system : "host" in s.api ? s.api.host : `HTTP API in ${path.posix.basename(s.api.file)}`;
const routeText = (s: SiteVia<"external">) => s.routes?.join(" or ");
const siteActs = (s: Site) => s.via === "sql" ? s.writes[0] : s.via === "external" ? apiOf(s) : undefined;
const actsOn = (s: Stop): string | undefined => {
  switch (s.kind) {
    case "store": case "external": return siteActs(s.site);
    case "target": case "queue": case "callback": case "register": case "dynamic": case "unresolved": return undefined;
    default: return s satisfies never;
  }
};
const handOff = (s: Stop) => s.kind === "callback" || s.kind === "register" ? s.site.system : s.kind === "target" ? siteActs(s.site) : writes(s);
const onlyReads = (s: Stop) => s.site.via === "external" && !!s.site.lookup;
const writes = (s: Stop) => onlyReads(s) ? undefined : actsOn(s);
const laterOf = (n: TraceNode) => { let c = 0; for (let p = n; p.parent; p = p.parent) c += +(p.via.kind === "define" || p.via.kind === "next"); return c; };
const runOrder = (seg: TraceNode) => {
  const out: TraceNode[] = [];
  const walk = (n: TraceNode): void => {
    if (n !== seg && n.cond && ERROR_BRANCH.has(n.cond.kind)) return;
    out.push(n);
    if (!n.hit) n.kids.forEach(walk);
  };
  walk(seg);
  return out.sort((a, b) => laterOf(a) - laterOf(b));
};
const rootOf = (n: TraceNode): TraceNode => n.parent ? rootOf(n.parent) : n;
const recursive = (n: TraceNode) => onPath(n.parent!, (scope) => scope === n.repeats!.scope);
const acts = (n: TraceNode) => !recursive(n) && rootOf(n) === rootOf(n.repeats!);
const effects = (n: TraceNode, seen: Set<TraceNode>): Stop[] => seen.has(n) ? [] : (seen.add(n), [...n.stops, ...n.kids.flatMap((k) => !k.repeats ? effects(k, seen) : acts(k) ? effects(k.repeats, seen) : [])]);
const does = (n: TraceNode) => !n.repeats ? n.stops : acts(n) ? effects(n.repeats, new Set()) : [];
const caller = (n: TraceNode) => n.repeats ? n.parent! : n;
const onPath = (n: TraceNode, test: (scope: string) => boolean) => { for (let p: TraceNode | undefined = n; p; p = p.parent) if (test(p.scope)) return true; return false; };
const shortId = (id: string) => (id.startsWith("external:") ? id.slice(9) : id.split("#")[1] ?? id);
const slug = (s: string) => s.toLowerCase().replace(/\(.*$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "flow";
const stripOut = ({ out, from, to, branches, ...rest }: Step): Branch => rest;
const joined = (a: Step, b: Step): Step => {
  const [first, ...rest] = [...Map.groupBy([...a.code, ...b.code], (c) => c.path)].map(([path, cs]) => ({ path, lines: merge(cs.flatMap((c) => c.lines).map(([x, y = x]): Span => [x, y]), 0), expect: [...new Set(cs.flatMap((c) => c.expect))].slice(0, 4) }));
  return {
    ...a,
    to: b.to ?? "",
    code: [first!, ...rest],
    ...(a.boundary || b.boundary ? { boundary: a.boundary && b.boundary ? { kind: a.boundary.kind, note: `${a.boundary.note}; then ${b.boundary.note}` } : (a.boundary ?? b.boundary)! } : {}),
    flow: { ...a.flow, calls: [...a.flow.calls, ...b.flow.calls], stops: [...a.flow.stops, ...b.flow.stops] },
  };
};
function merge(spans: Span[], gap: number) {
  const s = spans.filter(([a]) => a > 0).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of s) { const last = out.at(-1); if (last && a <= last[1] + gap) last[1] = Math.max(last[1], b); else out.push([a, b]); }
  return out;
}
function expectFor(s: { line: number; end?: number; text: string }, L: string[], ranges: Span[]) {
  const shown = (l: number) => ranges.some(([a, b]) => l >= a && l <= b);
  const file = L.join("\n"), name = s.text.split(/[(\s]/)[0].split(".").pop()!;
  return Array.from({ length: (s.end ?? s.line) - s.line + 1 }, (_, i) => s.line + i).filter(shown)
    .map((l) => (L[l - 1] ?? "").trim().slice(0, 60)).filter((c) => c.length > 3 && !/^(\/\/|\/\*|\*|#)/.test(c))
    .sort((a, b) => +!a.includes(name) - +!b.includes(name) || b.length - a.length)
    .find((c) => pinsLines(file, c)) ?? null;
}
function condText(c: Cond) {
  switch (c.kind) {
    case "handler": return `in an error handler (${c.test}, line ${c.line})`;
    case "catch": return `in a catch block (line ${c.line})`;
    case "dynamic": return `if ${c.test} dispatches here (line ${c.line})`;
    case "callback": return `when ${c.test} calls it back (line ${c.line})`;
    case "case": return `in case ${c.test} (line ${c.line})`;
    case "guard": return `when ${c.test}, which returns early (line ${c.line})`;
    case "else": return `when not ${c.test} (line ${c.line})`;
    case "||": case "??": return `when ${c.test} is falsy (line ${c.line})`;
    case "if": case "&&": return `when ${c.test} (line ${c.line})`;
    default: return c.kind satisfies never;
  }
}
function describeVia(v: Via, through: string[] | undefined, nameOf: (id: string) => string) {
  const thr = through?.length ? `, through ${through.map(nameOf).join(" → ")}` : "";
  switch (v.kind) {
    case "entry": return v.entry ? `entry point: ${v.entry.kind} ${v.entry.label}` : "start";
    case "then": return `named with --then: ${v.entry ? `${v.entry.kind} ${v.entry.label}` : v.named}`;
    case "queue": return `entry point ${v.entry.kind} ${v.entry.label}, which reads table \`${v.table}\` (${v.readAt})`;
    case "library": return `called later by ${v.site.system}, which \`${v.site.text}\` hands it to (${v.site.file}:${v.site.line})`;
    case "call": return `called at ${v.site.file}:${v.site.line}${thr}`;
    case "service": return `\`${v.site.text}\` on service ${shortId(v.site.service)}, implemented by ${v.layer ? `layer ${shortId(v.layer)}` : "this code"}${v.alternatives ? ` (one of ${v.alternatives.length} implementations)` : ""} (${v.site.file}:${v.site.line})${thr}`;
    case "next": return `run next by ${v.site.system}, named by \`${v.site.text}\` (${v.site.file}:${v.site.line})${thr}`;
    case "define": return `handed to ${v.site.system} by \`${v.site.text}\` (${v.site.file}:${v.site.line}), which calls it later${thr}`;
    case "callback": return `called back by ${v.site.system} from \`${v.site.text}\` (${v.site.file}:${v.site.line}), registered by ${v.registered.map((r) => `\`${r.text}\` at ${r.file}:${r.line}`).join(", ")}${thr}`;
    case "dynamic": return `\`${v.site.text}\` through interface ${v.site.iface}, ${v.candidates === 1 ? "whose only implementation in the repository is this" : `one of ${v.candidates} candidate implementations`} (${v.site.file}:${v.site.line})${thr}`;
    default: return v satisfies never;
  }
}
function stopText(s: Stop): string {
  const at = `${s.site.file}:${s.site.line}`;
  switch (s.kind) {
    case "target": return `--to: ${(s.site.via === "external" ? routeText(s.site) : undefined) ?? siteActs(s.site) ?? s.site.text} \`${s.site.text}\` (${at})`;
    case "store": {
      if (s.site.via === "external") return `store: ${s.site.system} \`${s.site.text}\` (${at})`;
      const { writes, reads } = s.site;
      return `store: ${writes.length ? `writes ${writes.join(", ")}` : ""}${writes.length && reads.length ? ", " : ""}${reads.length ? `reads ${reads.join(", ")}` : ""} (${at})`;
    }
    case "external": return `external: ${s.site.system}${s.site.routes ? ` ${routeText(s.site)}` : ""} \`${s.site.text}\` (${at})`;
    case "unresolved": case "dynamic": case "register": case "callback": case "queue": return `${s.kind}: ${s.note} (${at})`;
    default: return s satisfies never;
  }
}
function crossedInto(v: Root, nameOf: (id: string) => string, scope: string) {
  switch (v.kind) {
    case "then": return `  ⇣ then: ${v.named}`;
    case "library": return `  ⇣ ${v.site.system} calls back ${nameOf(scope)} (handed to it at ${v.site.file}:${v.site.line})`;
    case "queue": return `  ⇣ queue: ${v.entry.kind} ${v.entry.label} (${v.entry.file}:${v.entry.line}) reads table ${v.table}`;
    case "entry": return "";
    default: return v satisfies never;
  }
}
function render(segments: TraceNode<Root>[], start: Start, boundaries: { step: string; kind: string; note: string | undefined }[], omitted: { scope: string; at: string; why: string }[], steps: Step[], tree: unknown, choices: string[], later: string[], short: { from: string; calls: string[] }[], nameOf: (id: string) => string) {
  const out = [`Flow from ${start.entry ? `${start.entry.kind} ${start.entry.label} (${start.entry.file}:${start.entry.line})` : start.scope}`];
  const walk = (n: TraceNode, ind: string): void => {
    const v = n.via.kind === "service" ? `  [${shortId(n.via.site.service)}.${n.via.site.member} → ${n.via.layer ? shortId(n.via.layer) : "impl"}]` : n.via.kind === "callback" || n.via.kind === "define" ? `  [callback from ${n.via.site.system}]` : n.via.kind === "queue" ? `  [reads table ${n.via.table}]` : "";
    const c = n.cond ? `  (${condText(n.cond)})` : "";
    out.push(`${ind}${nameOf(n.scope)}  ${n.file}:${n.start}${v}${c}${n.hit ? "  ← target" : ""}${n.repeats ? "  (again)" : ""}`);
    for (const s of n.stops) if (s.kind !== "target") out.push(`${ind}  ■ ${stopText(s)}`);
    n.kids.forEach((k) => walk(k, ind + "  "));
  };
  if (tree) segments.forEach((r, i) => { if (i) out.push(crossedInto(r.via, nameOf, r.scope)); walk(r, "  "); });
  else {
    const line = (j: Step | Branch, mark: string) => {
      out.push(`  ${mark} ${j.id.padEnd(24)} ${j.code.map((c) => `${c.path}:${c.lines.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(",")}`).join(" ")}  ${j.flow.via}${j.flow.when ? `; ${j.flow.when}` : ""}`);
      for (const s of j.flow.stops.filter((x) => !/^(queue|callback|dynamic|unresolved)/.test(x)).slice(0, 4)) out.push(`        ■ ${s}`);
      if (j.boundary) out.push(`        ⚑ ${j.boundary.kind}: ${j.boundary.note}`);
    };
    steps.forEach((j, i) => { line(j, `${i + 1}.`.padEnd(3)); for (const b of j.branches ?? []) line(b, "  ↳"); });
    out.push("", "(--tree prints every traced hop; --json prints the skeleton)");
  }
  if (boundaries.length && tree) { out.push("", "Boundaries static tracing cannot cross (the writer must explain these):"); for (const b of boundaries) out.push(`  ${b.step}: ${b.kind}: ${b.note}`); }
  if (choices.length) { out.push("", "The path takes these conditions as given; check each against the input, and name another branch with --via:"); for (const c of choices) out.push(`  ${c}`); }
  for (const l of later) out.push("", l);
  for (const { from, calls } of short) out.push("", `The hop from ${from} ends at the last write it always makes. Name where it hands over to the next hop with --to${calls.length ? `, such as one of the calls out of it: ${calls.slice(-8).join(", ")}` : ""}.`);
  if (omitted.length) { out.push("", `Hops with stores or boundaries left out of the skeleton (${omitted.length}); raise --max or start a flow there:`); for (const o of omitted) out.push(`  ${o.scope} (${o.at}): ${o.why}`); }
  return out.join("\n");
}

export const writeFlow = (atlas: Atlas, r: Flow, opts: { out?: string }) => Effect.gen(function* () {
  const out = path.resolve(opts.out ?? atlas.work("flows", `${r.id}.json`));
  yield* writeJSON(out, r.walkthrough);
  return out;
});
