// Effect adapter: the units an Effect program declares, read from the TypeScript program built in ts.ts.
//
//   services   classes extending Context.Service / Context.Tag / Effect.Service / ServiceMap.Service
//              (and Context.GenericTag constants)
//   layers     every top-level declaration or static class member that builds a Layer: what it provides
//              (the tag passed to Layer.effect / scoped / succeed / sync), what it requires (services it
//              `yield*`s), and which other layers it composes (Layer.provide / merge / mergeAll / pipe)
//   externals  services that come from outside the repository, such as SqlClient.SqlClient, which mark
//              the edges to databases, HTTP clients and other platform systems
//   entries    runMain / Layer.launch, HttpRouter and HttpApiEndpoint routes, forked background fibers,
//              and any call named in atlas.json "units.entryCalls" (e.g. {"call": "runWorker", "kind": "worker"})
//   uses       which declaration `yield*`s which service, anywhere in the code
//
// Unit ids are declaration ids (`path#Name`), or `path#Class.member` for a static member such as a
// service's `layer`, or `path#Class.Default` for an Effect.Service's generated layer.
import type ts from "typescript";
import type { Entry, Use } from "../facts.ts";
import type { TsContext } from "./ts.ts";

interface LayerBuild { id: string; name: string; file: string; start: number; end: number; provides: Set<string>; requires: Set<string>; composes: Set<string>; kinds: Set<string> }
interface ServiceBuild { id: string; name: string; key: string | undefined; file: string; start: number; end: number; style: string }

const SERVICE_RE = /^(Context|ServiceMap|Effect)\.(Service|Tag|GenericTag|Key|Reference)\b/;
const PROVIDE = new Set(["effect", "scoped", "succeed", "sync", "effectDiscard", "scopedDiscard"]);
const ROUTE_RE = /^(HttpRouter|HttpApiEndpoint|Router)\.(add|get|post|put|patch|del|delete|all|route|head|options)$/;

export function effectUnits(ctx: TsContext, { isTest, entryCalls = [] }: { isTest: (f: string) => boolean | undefined; entryCalls?: { call: string; kind?: string }[] }) {
  const { ts, checker, sources, decls, declOfNode, symbolTarget, lineOf } = ctx;
  const services: Record<string, ServiceBuild> = {}, layers: Record<string, LayerBuild> = {}, externals: Record<string, { name: string; module: string; requiredBy: Set<string> }> = {}, entries: Entry[] = [], uses = new Map<string, Use>();
  const sym = (n: ts.Node) => { try { return checker.getSymbolAtLocation(n); } catch { return undefined; } };
  const text = (n: ts.Node) => n.getText().replace(/\s+/g, "");
  const calleeText = (call: ts.CallExpression) => text(call.expression).replace(/<.*>$/, "");

  // --- Services ------------------------------------------------------------------------------------
  const effectServiceClasses = new Set<ts.Node>();
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    for (const st of sf.statements) {
      if (ts.isClassDeclaration(st) && st.name) {
        const ext = st.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        if (!ext || !SERVICE_RE.test(text(ext.expression))) continue;
        const id = declOfNode.get(st)!;
        const key = ext.getText().match(/\(\s*["'`]([^"'`]+)["'`]/)?.[1];
        services[id] = { id, name: st.name.text, key, file: f, start: decls[id]!.start, end: decls[id]!.end, style: text(ext.expression).match(SERVICE_RE)![0] };
        if (/^Effect\.Service/.test(text(ext.expression))) effectServiceClasses.add(st);
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || !ts.isCallExpression(d.initializer) || !SERVICE_RE.test(calleeText(d.initializer))) continue;
          const id = declOfNode.get(st) ?? declOfNode.get(d);
          if (!id) continue;
          services[id] = { id, name: d.name.text, key: d.initializer.arguments[0] && ts.isStringLiteralLike(d.initializer.arguments[0]) ? d.initializer.arguments[0].text : undefined, file: f, start: decls[id]!.start, end: decls[id]!.end, style: calleeText(d.initializer) };
        }
      }
    }
  }

  // --- Helpers -----------------------------------------------------------------------------------
  const topNode = (n: ts.Node) => { while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent; return n; };
  const ownerOf = (n: ts.Node): string => {
    const top = topNode(n);
    const topId = declOfNode.get(top) ?? (ts.isVariableStatement(top) ? top.declarationList.declarations.map((d) => declOfNode.get(d)).find(Boolean) : undefined) ?? `${ctx.rel(n.getSourceFile().fileName)}#(top-level)`;
    if (ts.isClassDeclaration(top)) {
      if (effectServiceClasses.has(top) && top.heritageClauses?.some((h) => n.pos >= h.pos && n.end <= h.end)) return `${topId}.Default`;
      for (let p: ts.Node = n; p && p !== top; p = p.parent) if (ts.isPropertyDeclaration(p) && p.parent === top && p.name && ts.isIdentifier(p.name) && p.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) return `${topId}.${p.name.text}`;
    }
    return topId;
  };
  const externalOf = (expr: ts.Expression) => {
    let left: ts.Expression = expr;
    while (ts.isPropertyAccessExpression(left)) left = left.expression;
    if (!ts.isIdentifier(left)) return null;
    const s = sym(left);
    const d = s?.declarations?.[0];
    let imp: ts.Node | undefined = d;
    while (imp && !ts.isImportDeclaration(imp)) imp = imp.parent;
    if (!imp || !ts.isStringLiteral(imp.moduleSpecifier)) return null;
    if (ctx.resolve(ctx.rel(expr.getSourceFile().fileName), imp.moduleSpecifier.text) !== null) return null;
    const name = text(expr);
    return /^[A-Z]\w*(\.[A-Z]\w*)*$/.test(name) ? { name, module: imp.moduleSpecifier.text } : null;
  };
  // What a `yield*` or a Layer tag argument names: an in-repo service, an external service, or nothing.
  const serviceOf = (expr: ts.Expression): string | null => {
    if (expr.kind === ts.SyntaxKind.ThisKeyword) {
      const id = declOfNode.get(topNode(expr));
      return id && services[id] ? id : null;
    }
    if (ts.isIdentifier(expr)) {
      const t = symbolTarget(sym(expr));
      if (t) return services[t] ? t : null;
      const e = externalOf(expr);
      if (!e) return null;
      externals[e.name] ??= { name: e.name, module: e.module, requiredBy: new Set() };
      return `external:${e.name}`;
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const left = ts.isIdentifier(expr.expression) ? symbolTarget(sym(expr.expression)) : null;
      if (left) return null; // a static member of an in-repo class, such as Service.make
      const t = symbolTarget(sym(expr.name));
      if (t) return services[t] ? t : null;
      const e = externalOf(expr);
      if (e) { externals[e.name] ??= { name: e.name, module: e.module, requiredBy: new Set() }; return `external:${e.name}`; }
    }
    return null;
  };
  // A unit's lines: its declaration, or for Class.member the static property that holds it.
  const layer = (id: string, node: ts.Node) => {
    if (!layers[id]) {
      const sf = node.getSourceFile();
      let span: { start: number; end: number } | undefined = decls[id];
      if (!span) {
        let p: ts.Node = node;
        while (p && !ts.isPropertyDeclaration(p) && !ts.isSourceFile(p)) p = p.parent;
        const n = p && ts.isPropertyDeclaration(p) ? p : node;
        span = { start: lineOf(sf, n.getStart(sf)), end: lineOf(sf, n.getEnd()) };
      }
      layers[id] = { id, name: id.split("#")[1]!, file: ctx.rel(sf.fileName), start: span.start, end: span.end, provides: new Set(), requires: new Set(), composes: new Set(), kinds: new Set() };
    }
    return layers[id]!;
  };

  // --- Walk ----------------------------------------------------------------------------------------
  const inline: Record<string, Set<string>> = {}; // service -> owners that provide it without a Layer constructor (provideService, Context.add)
  const compositeCandidates = new Map<string, ts.Node>(); // owner -> Set of referenced unit ids, resolved after all layers are known
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    const visit = (n: ts.Node) => {
      if (ts.isYieldExpression(n) && n.asteriskToken && n.expression) {
        const s = serviceOf(n.expression);
        if (s) {
          const from = ownerOf(n);
          const k = `${from}\t${s}`;
          const u = uses.get(k) ?? { from, to: s, count: 0, file: f, line: lineOf(sf, n.getStart(sf)) };
          u.count++;
          uses.set(k, u);
        }
      }
      if (ts.isCallExpression(n)) {
        const callee = calleeText(n);
        const m = callee.match(/^Layer\.(\w+)$/);
        if (m && PROVIDE.has(m[1]!)) {
          const L = layer(ownerOf(n), n);
          L.kinds.add(m[1]!);
          if (/Discard$/.test(m[1])) entries.push({ kind: "process", label: `${L.name} (Layer.${m[1]})`, file: f, line: lineOf(sf, n.getStart(sf)), unit: L.id });
          if (!/Discard$/.test(m[1]) && n.arguments[0]) { const s = serviceOf(n.arguments[0]); if (s) L.provides.add(s); }
        }
        if (/^Layer\./.test(callee) || /\.pipe$/.test(callee)) { const o = ownerOf(n); if (!compositeCandidates.has(o)) compositeCandidates.set(o, n); }
        if (/^(Effect\.provideService|Context\.(add|make)|Layer\.succeedContext)$/.test(callee)) for (const a of n.arguments) { const s = serviceOf(a); if (s && services[s]) (inline[s] ??= new Set()).add(ownerOf(n)); }
        const lit = n.arguments.filter((a) => ts.isStringLiteralLike(a)).map((a) => (a as ts.StringLiteralLike).text);
        if (/\.runMain$/.test(callee) || callee === "Layer.launch") entries.push({ kind: "main", label: `${callee}(${text(n.arguments[0] ?? n).slice(0, 60)})`, file: f, line: lineOf(sf, n.getStart(sf)), unit: ownerOf(n) });
        else if (ROUTE_RE.test(callee) && lit.length) {
          const method = lit.find((s) => /^[A-Z]+$|^\*$/.test(s));
          const p = lit.find((s) => s.startsWith("/") || s === "*");
          entries.push({ kind: "route", label: [method, p ?? lit[0]].filter(Boolean).join(" "), method, path: p, file: f, line: lineOf(sf, n.getStart(sf)), unit: ownerOf(n) });
        } else if (/^Effect\.fork(Scoped|Daemon|In)$/.test(callee) || callee.endsWith(".forkScoped") || callee.endsWith(".forkDaemon")) entries.push({ kind: "background", label: callee, file: f, line: lineOf(sf, n.getStart(sf)), unit: ownerOf(n) });
        else for (const ec of entryCalls) if (callee === ec.call || callee.endsWith("." + ec.call)) entries.push({ kind: ec.kind ?? "entry", label: `${ec.call}${lit[0] ? ` "${lit[0]}"` : ""}`, file: f, line: lineOf(sf, n.getStart(sf)), unit: ownerOf(n) });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  for (const cls of effectServiceClasses) {
    const id = declOfNode.get(cls)!;
    layer(`${id}.Default`, cls).provides.add(id);
    layers[`${id}.Default`]!.kinds.add("Effect.Service");
  }

  // Requirements: the services a layer's own code yields.
  for (const u of uses.values()) if (layers[u.from] && !layers[u.from].provides.has(u.to)) layers[u.from].requires.add(u.to);

  // Composition: inside any declaration that calls Layer.* or .pipe, references to layer units.
  const unitRef = (node: ts.Node) => {
    if (ts.isIdentifier(node)) { const t = symbolTarget(sym(node)); return t && layers[t] ? t : null; }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const c = symbolTarget(sym(node.expression));
      const id = c && `${c}.${node.name.text}`;
      return id && layers[id] ? id : null;
    }
    return null;
  };
  for (const [owner, anyNode] of compositeCandidates) {
    const top = topNode(anyNode);
    const found = new Set<string>();
    const walk = (n: ts.Node) => {
      const ownerHere = ownerOf(n);
      if (ownerHere === owner) {
        const r = unitRef(n);
        if (r && r !== owner) found.add(r);
      }
      if (!(ts.isPropertyAccessExpression(n) && unitRef(n))) ts.forEachChild(n, walk);
    };
    walk(top);
    if (!found.size) continue;
    const L = layer(owner, anyNode);
    if (!L.kinds.size) L.kinds.add(owner.endsWith("#(top-level)") ? "program" : "composite");
    for (const r of found) L.composes.add(r);
  }

  for (const u of uses.values()) if (u.to.startsWith("external:")) externals[u.to.slice(9)]?.requiredBy.add(u.from);
  const providedBy: Record<string, string[]> = {};
  for (const L of Object.values(layers)) for (const s of L.provides) (providedBy[s] ??= []).push(L.id);
  const usedBy: Record<string, string[]> = {};
  for (const u of uses.values()) (usedBy[u.to] ??= []).push(u.from);
  const arr = (s: Iterable<string>) => [...s].sort();
  return {
    services: Object.values(services).map((s) => ({ ...s, providedBy: providedBy[s.id] ?? [], providedInline: arr(inline[s.id] ?? []), usedBy: [...new Set(usedBy[s.id] ?? [])].sort() })),
    layers: Object.values(layers).map((L) => ({ ...L, provides: arr(L.provides), requires: arr(L.requires), composes: arr(L.composes), kinds: arr(L.kinds) })),
    externals: Object.values(externals).map((e) => ({ ...e, requiredBy: arr(e.requiredBy) })),
    entries: entries.filter((e, i) => entries.findIndex((x) => x.file === e.file && x.line === e.line) === i),
    uses: [...uses.values()],
  };
}
