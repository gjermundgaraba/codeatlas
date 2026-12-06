import type ts from "typescript";
import type * as Types from "effect/Types";
import type { CallEntry, Use } from "../schema.ts";
import type { Framework, ServiceRef } from "./calls.ts";
import type { TsContext } from "./ts.ts";

interface LayerBuild { id: string; name: string; file: string; start: number; end: number; provides: Set<string>; requires: Set<string>; composes: Set<string>; kinds: Set<string> }
interface ServiceBuild { id: string; name: string; key: string | undefined; file: string; start: number; end: number; style: string }

export const EFFECT_IMPORT = /^(effect($|\/)|@effect\/)/;
const CONTEXT_RE = /^(HttpServerRequest|HttpServerResponse|HttpRouter|HttpApp|Scope|Tracer|Clock|Random|Logger|ConfigProvider|FiberRef|References)(\.|$)/;
const SERVICE_RE = /^(Context|ServiceMap|Effect)\.(Service|Tag|GenericTag|Key|Reference)\b/;
const PROVIDE = new Set(["effect", "scoped", "succeed", "sync", "effectDiscard", "scopedDiscard"]);
const LAYER_ARGUMENTS = /^Layer\.(provide|provideMerge|merge|mergeAll)$/;
const ROUTE_RE = /^(HttpRouter|HttpApiEndpoint|Router)\.(add|get|post|put|patch|del|delete|all|route|head|options)$/;

const externalRef = ({ ts, sym, importOf, text }: TsContext, expr: ts.Expression | ts.EntityName) => {
  let head: ts.Node = expr;
  while (ts.isPropertyAccessExpression(head) || ts.isQualifiedName(head)) head = ts.isQualifiedName(head) ? head.left : head.expression;
  const imp = ts.isIdentifier(head) ? importOf(sym(head)) : null;
  return imp?.external ? { name: text(expr), module: imp.spec, imported: imp.name, member: head !== expr } : null;
};
const isLayerModule = (r: { module: string; imported: string | null }) => r.module === "effect/Layer" || (r.module === "effect" && r.imported === "Layer");

export function serviceLookup(ctx: TsContext, services: ReadonlySet<string>) {
  const { ts, declOfNode, topNode, symbolTarget, sym } = ctx;
  const service = (id: string | null | undefined): ServiceRef | null => (id && services.has(id) ? { kind: "service", id } : null);
  const external = (expr: ts.Expression | ts.EntityName): ServiceRef | null => {
    const r = externalRef(ctx, expr);
    return r && /^[A-Z]\w*(\.[A-Z]\w*)*$/.test(r.name) && !CONTEXT_RE.test(r.name) ? { kind: "external", name: r.name, module: r.module } : null;
  };
  return (expr: ts.Expression | ts.EntityName): ServiceRef | null => {
    if (expr.kind === ts.SyntaxKind.ThisKeyword) return service(declOfNode.get(topNode(expr)));
    if (ts.isIdentifier(expr)) { const t = symbolTarget(sym(expr)); return t ? service(t) : external(expr); }
    const [left, right] = ts.isPropertyAccessExpression(expr) ? [expr.expression, expr.name] : ts.isQualifiedName(expr) ? [expr.left, expr.right] : [];
    if (!left || !right || (ts.isIdentifier(left) && symbolTarget(sym(left)))) return null;
    const t = symbolTarget(sym(right));
    return t ? service(t) : external(expr);
  };
}

export function effectUnits(ctx: TsContext, { isTest }: { isTest: (f: string) => boolean | undefined }) {
  const { ts, checker, sources, decls, declOfNode, topNode, topOf, symbolTarget, lineOf, sym, aliased, text, calleeText, isFn, unwrap, outer, returnedBy, stringOf } = ctx;
  const services: Record<string, ServiceBuild> = {}, layers: Record<string, LayerBuild> = {}, externals: Record<string, { name: string; module: string; requiredBy: Set<string> }> = {}, entries: CallEntry[] = [], uses = new Map<string, Types.Mutable<Use>>();

  const effectServiceClasses = new Set<ts.Node>();
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    for (const st of sf.statements) {
      if (ts.isClassDeclaration(st) && st.name) {
        const ext = st.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        if (!ext || !SERVICE_RE.test(text(ext.expression))) continue;
        const id = declOfNode.get(st)!;
        const key = ext.getText().match(/\(\s*["'`]([^"'`]+)["'`]/)?.[1];
        services[id] = { id, name: st.name.text, key, file: f, start: decls[id].start, end: decls[id].end, style: text(ext.expression).match(SERVICE_RE)![0] };
        if (/^Effect\.Service/.test(text(ext.expression))) effectServiceClasses.add(st);
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || !ts.isCallExpression(d.initializer) || !SERVICE_RE.test(calleeText(d.initializer))) continue;
          const id = declOfNode.get(st) ?? declOfNode.get(d);
          if (!id) continue;
          services[id] = { id, name: d.name.text, key: d.initializer.arguments[0] && ts.isStringLiteralLike(d.initializer.arguments[0]) ? d.initializer.arguments[0].text : undefined, file: f, start: decls[id].start, end: decls[id].end, style: calleeText(d.initializer) };
        }
      }
    }
  }

  const lookup = serviceLookup(ctx, new Set(Object.keys(services)));
  const ownerOf = (n: ts.Node): string => {
    const top = topNode(n);
    const topId = topOf(n) ?? `${ctx.rel(n.getSourceFile().fileName)}#(top-level)`;
    if (ts.isClassDeclaration(top)) {
      if (effectServiceClasses.has(top) && top.heritageClauses?.some((h) => n.pos >= h.pos && n.end <= h.end)) return `${topId}.Default`;
      for (let p: ts.Node = n; p && p !== top; p = p.parent) if (ts.isPropertyDeclaration(p) && p.parent === top && p.name && ts.isIdentifier(p.name) && p.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) return `${topId}.${p.name.text}`;
    }
    return topId;
  };
  const serviceOf = (expr: ts.Expression): string | null => {
    const r = lookup(expr);
    if (r?.kind !== "external") return r?.id ?? null;
    externals[r.name] ??= { name: r.name, module: r.module, requiredBy: new Set() };
    return `external:${r.name}`;
  };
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
      layers[id] = { id, name: id.split("#")[1], file: ctx.rel(sf.fileName), start: span.start, end: span.end, provides: new Set(), requires: new Set(), composes: new Set(), kinds: new Set() };
    }
    return layers[id];
  };

  const layerArgument = (x: ts.Expression) => {
    const [holder, member] = ts.isIdentifier(x) ? [x, ""] : ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression) ? [x.expression, `.${x.name.text}`] : [null, ""];
    const d = holder && aliased(sym(holder))?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !ts.isSourceFile(d.parent.parent.parent)) return;
    const top = symbolTarget(sym(holder));
    if (top) layer(top + member, d);
  };
  const libraryLayer = (x: ts.Expression) => {
    const r = externalRef(ctx, ts.isCallExpression(x) ? x.expression : x);
    return r?.member && !isLayerModule(r) ? r.name : null;
  };
  const libraryLayersByOwner = new Map<string, Set<string>>();
  const serviceIn = (expr: ts.Expression) => { const r = lookup(unwrap(expr)); return r?.kind === "service" ? r.id : null; };
  const makers = new Map<ts.Node, string>();
  const returns = (fn: ts.Node): ts.Expression[] => {
    const out: ts.Expression[] = [];
    const walk = (x: ts.Node) => { if (ts.isReturnStatement(x) && x.expression) out.push(x.expression); else if (!isFn(x)) ts.forEachChild(x, walk); };
    ts.forEachChild(fn, walk);
    return out;
  };
  const madeFrom = (n: ts.Node): ts.Identifier[] => {
    const x = unwrap(n);
    if (ts.isYieldExpression(x)) return x.expression ? madeFrom(x.expression) : [];
    if (ts.isIdentifier(x)) {
      const d = aliased(sym(x))?.valueDeclaration;
      return d && ts.isVariableDeclaration(d) && d.initializer && ts.isYieldExpression(unwrap(d.initializer)) ? madeFrom(d.initializer) : [x];
    }
    if (!ts.isCallExpression(x)) return [];
    const gen = /^Effect\.(gen|fn\w*)$/.test(calleeText(x)) ? x.arguments.find(isFn) : undefined;
    return gen ? returns(gen).flatMap(madeFrom) : madeFrom(x.expression);
  };
  const inlineProvidersByService: Record<string, Set<string>> = {};
  const compositeCallByOwner = new Map<string, ts.CallExpression>();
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
        if (m && PROVIDE.has(m[1])) {
          const L = layer(ownerOf(n), n);
          L.kinds.add(m[1]);
          if (/Discard$/.test(m[1])) entries.push({ kind: "process", label: `${L.name} (Layer.${m[1]})`, file: f, line: lineOf(sf, n.getStart(sf)), end: lineOf(sf, n.getEnd()), unit: L.id });
          if (!/Discard$/.test(m[1]) && n.arguments[0]) { const s = serviceOf(n.arguments[0]); if (s) L.provides.add(s); }
          const made = /^(effect|scoped|sync)$/.test(m[1]) && n.arguments[0] && n.arguments[1] ? serviceIn(n.arguments[0]) : null;
          if (made) for (const id of madeFrom(n.arguments[1])) {
            const d = aliased(sym(id))?.valueDeclaration;
            if (d && ts.isVariableDeclaration(d) && d.initializer) makers.set(unwrap(d.initializer), made);
          }
        }
        if (LAYER_ARGUMENTS.test(callee)) for (const a of n.arguments) {
          layerArgument(unwrap(a));
          const lib = libraryLayer(unwrap(a)), o = ownerOf(n);
          if (lib) (libraryLayersByOwner.get(o) ?? libraryLayersByOwner.set(o, new Set()).get(o)!).add(`external:${lib}`);
        }
        if (/^Layer\./.test(callee) || /\.pipe$/.test(callee)) { const o = ownerOf(n); if (!compositeCallByOwner.has(o)) compositeCallByOwner.set(o, n); }
        if (/^(Effect\.provideService|Context\.(add|make)|Layer\.succeedContext)$/.test(callee)) for (const a of n.arguments) { const s = serviceOf(a); if (s && services[s]) (inlineProvidersByService[s] ??= new Set()).add(ownerOf(n)); }
        const lit = n.arguments.filter((a) => ts.isStringLiteralLike(a) || ts.isTemplateExpression(a)).map((a) => stringOf(a, "*"));
        if (/\.runMain$/.test(callee) || callee === "Layer.launch") entries.push({ kind: "main", label: `${callee}(${text(n.arguments[0] ?? n).slice(0, 60)})`, file: f, line: lineOf(sf, n.getStart(sf)), end: lineOf(sf, n.getEnd()), unit: ownerOf(n) });
        else if (ROUTE_RE.test(callee) && lit.length) {
          const method = lit.find((s) => /^[A-Z]+$|^\*$/.test(s));
          const p = lit.find((s) => s.startsWith("/") || s === "*");
          entries.push({ kind: "route", label: [method, p ?? lit[0]].filter(Boolean).join(" "), method, path: p, file: f, line: lineOf(sf, n.getStart(sf)), end: lineOf(sf, n.getEnd()), unit: ownerOf(n) });
        } else if (/^Effect\.fork(Scoped|Daemon|In)$/.test(callee) || callee.endsWith(".forkScoped") || callee.endsWith(".forkDaemon")) entries.push({ kind: "background", label: callee, file: f, line: lineOf(sf, n.getStart(sf)), end: lineOf(sf, n.getEnd()), unit: ownerOf(n) });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  const factories = new Set(Object.keys(layers));
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        const call = d.initializer;
        if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue;
        const factory = symbolTarget(sym(call.expression));
        if (!factory || !factories.has(factory)) continue;
        const F = layers[factory], L = layer(ownerOf(call), call);
        for (const k of F.kinds) L.kinds.add(k);
        for (const s of F.provides) L.provides.add(s);
        if ([...F.kinds].some((k) => /Discard$/.test(k))) entries.push({ kind: "process", label: `${L.name} (${F.name})`, file: f, line: lineOf(sf, call.getStart(sf)), end: lineOf(sf, call.getEnd()), unit: L.id });
      }
    }
  }
  // Effect 3's Effect.Service generates the static Default layer; there is no property declaration to visit.
  for (const cls of effectServiceClasses) {
    const id = declOfNode.get(cls)!;
    layer(`${id}.Default`, cls).provides.add(id);
    layers[`${id}.Default`].kinds.add("Effect.Service");
  }

  for (const u of uses.values()) if (layers[u.from] && !layers[u.from].provides.has(u.to)) layers[u.from].requires.add(u.to);

  const unitRef = (node: ts.Node) => {
    if (ts.isIdentifier(node)) { const t = symbolTarget(sym(node)); return t && layers[t] ? t : null; }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const c = symbolTarget(sym(node.expression));
      const id = c && `${c}.${node.name.text}`;
      return id && layers[id] ? id : null;
    }
    return null;
  };
  for (const [owner, call] of compositeCallByOwner) {
    const top = topNode(call);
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
    const libraries = libraryLayersByOwner.get(owner) ?? [];
    if (!found.size && !layers[owner]) continue;
    const L = layer(owner, call);
    if (found.size && !L.kinds.size) L.kinds.add(owner.endsWith("#(top-level)") ? "program" : "composite");
    for (const r of [...found, ...libraries]) L.composes.add(r);
  }

  for (const u of uses.values()) if (u.to.startsWith("external:")) externals[u.to.slice(9)]?.requiredBy.add(u.from);
  const providedBy: Record<string, string[]> = {};
  for (const L of Object.values(layers)) for (const s of L.provides) (providedBy[s] ??= []).push(L.id);
  const usedBy: Record<string, string[]> = {};
  for (const u of uses.values()) (usedBy[u.to] ??= []).push(u.from);
  const arr = (s: Iterable<string>) => [...s].sort();
  const members = new Map<string, ts.TypeElement[]>(), shapes = new Map<ts.Node, string>();
  for (const sv of Object.values(services)) {
    const found: ts.TypeElement[] = [];
    members.set(sv.id, found);
    const sf = sources.find(([f]) => f === sv.file)?.[1];
    const st = sf?.statements.find((x) => declOfNode.get(x) === sv.id);
    let call: any = st && ts.isClassDeclaration(st) ? st.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression
      : st && ts.isVariableStatement(st) ? st.declarationList.declarations[0]?.initializer : undefined;
    while (call && ts.isCallExpression(call) && !call.typeArguments?.length) call = call.expression;
    const parts = (t: ts.TypeNode): ts.TypeNode[] => (ts.isIntersectionTypeNode(t) ? t.types.flatMap(parts) : ts.isParenthesizedTypeNode(t) ? parts(t.type) : [t]);
    for (const ta of (call?.typeArguments ?? []).flatMap(parts)) {
      if (ts.isTypeLiteralNode(ta)) found.push(...ta.members);
      if (!ts.isTypeReferenceNode(ta)) continue;
      const t = aliased(sym(ts.isQualifiedName(ta.typeName) ? ta.typeName.right : ta.typeName));
      const d = t?.declarations?.find((x): x is ts.InterfaceDeclaration | ts.TypeAliasDeclaration => ts.isInterfaceDeclaration(x) || ts.isTypeAliasDeclaration(x));
      if (d && ctx.fileSet.has(ctx.rel(d.getSourceFile().fileName))) { found.push(...(ts.isInterfaceDeclaration(d) ? d.members : ts.isTypeLiteralNode(d.type) ? d.type.members : [])); shapes.set(d, sv.id); }
    }
  }
  const framework: Framework = {
    runtime: EFFECT_IMPORT,
    holdsFn: /^(Effect\.(gen|fn\w*)|Action\.\w+|\w+\.implement)$/,
    handler: /^(orElse\w*|on(Failure|Interrupt|Exit)|tapError\w*|tapCause\w*|ensuring|ifFailure|whenFalse)$/,
    services: members,
    shapes,
    wired: new Set([...Object.keys(services), ...Object.keys(layers)]),
    serviceOf: (expr) => { const r = lookup(expr); return r?.kind === "external" && !externals[r.name] ? null : r; },
    implemented: (obj) => {
      const p = outer(obj);
      if (ts.isCallExpression(p)) {
        const c = calleeText(p);
        if (/\.of$/.test(c) && ts.isPropertyAccessExpression(p.expression)) return serviceIn(p.expression.expression);
        return /^(Layer\.(succeed|sync)|Context\.(add|make)|Effect\.provideService)$/.test(c) && p.arguments[1] === obj ? serviceIn(p.arguments[0]) : null;
      }
      let call = returnedBy(obj)?.parent;
      if (call && makers.has(call)) return makers.get(call)!;
      if (call && ts.isCallExpression(call) && /^Effect\.(gen|fn\w*)$/.test(calleeText(call))) call = call.parent;
      const made = call && ts.isCallExpression(call) && /^Layer\.(effect|scoped|sync)$/.test(calleeText(call)) && call.arguments[0] ? serviceIn(call.arguments[0]) : null;
      const t = checker.getContextualType(obj);
      return made ?? (t?.aliasSymbol ?? t?.getSymbol())?.declarations?.map((d) => shapes.get(d)).find(Boolean) ?? null;
    },
  };
  return {
    framework,
    units: {
      services: Object.values(services).map((s) => ({ ...s, providedBy: providedBy[s.id] ?? arr(inlineProvidersByService[s.id] ?? []), usedBy: [...new Set(usedBy[s.id] ?? [])].sort() })),
      layers: Object.values(layers).map((L) => ({ ...L, provides: arr(L.provides), requires: arr(L.requires), composes: arr(L.composes), kinds: arr(L.kinds) })),
      externals: Object.values(externals).map((e) => ({ ...e, requiredBy: arr(e.requiredBy) })),
      uses: [...uses.values()],
    },
    entries,
  };
}
