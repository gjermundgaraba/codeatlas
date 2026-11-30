import type ts from "typescript";
import { FUNCTION_PARAMETER_MEMBER, callTargets, paramTargets, type Bind, type Calls, type Cond, type Entry, type Guard, type Scope, type Site, type Units } from "../facts.ts";
import type { TsContext } from "./ts.ts";
import { serviceLookup } from "./effect.ts";

type Binding =
  | { kind: "service"; service: string }
  | { kind: "client"; client: string; key: string; store?: boolean }
  | { kind: "imported"; imported: string }
  | { kind: "made"; made: string }
  | { kind: "contract"; contract: string; client: string; key: string };

const CONTRACT_DISPATCH_PREFIX = "contract:";
const FRAMEWORK = /^(effect|@effect\/|node:|react$|react-dom|@types\/|tslib$)/;
const STORE = /sql|\bdb\b|database|redis|\bkv\b|mongo|prisma|drizzle|knex|kysely|postgres|\bpg\b|mysql|sqlite|dynamo|firestore|storage|cache/i;
const CLIENT_TYPE = /(Client|Adapter|Harness|Runtime|Api|API|Sdk|SDK|Connection|Pool|Session|Conversation|Bus|Queue|Broker|Bot|Server|Socket|Transport|Store|Database|Db|Cache|Octokit|Agent)$/;
const DATA_METHOD = /^(map|filter|join|find|findIndex|forEach|reduce|some|every|includes|slice|splice|push|pop|shift|concat|sort|flat|flatMap|keys|values|entries|toString|trim|split|replace|startsWith|endsWith|indexOf|at|get|has|set|then|catch|finally|pipe)$/;
const HANDLER = /^(catch\w*|orElse\w*|on(Error|Failure|Interrupt|Exit)|tapError\w*|tapCause\w*|ensuring|retry\w*|ifFailure|whenFalse)$/;

const isStoreName = (s: string) => STORE.test(s);
const HOLDS_FN = /^(Effect\.(gen|fn\w*)|Action\.\w+|\w+\.implement)$/;

const sqlOf = (q: string) => {
  const kw = q.match(/\b(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|SELECT|WITH|CREATE|REPLACE\s+INTO)\b/i);
  if (!kw) return null;
  const writes = [...q.matchAll(/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["`]?(\w+)/gi)].map((m) => m[1]);
  const reads = [...q.matchAll(/\b(?:FROM|JOIN)\s+["`]?(\w+)/gi)].map((m) => m[1]).filter((t) => !/^(SELECT|\?)$/i.test(t));
  const uniq = (a: string[]) => [...new Set(a.map((t) => t.toLowerCase()))];
  const from = q.match(/\bSELECT\b[\s\S]*?\bFROM\s+["`]?(\w+)/i)?.[1]?.toLowerCase();
  return { from, writes: uniq(writes), reads: uniq(reads.filter((t) => !writes.some((w) => w.toLowerCase() === t.toLowerCase()) || /\bSELECT\b/i.test(q))), keyword: kw[0], ordered: /\bORDER\s+BY\b/i.test(q) };
};

export function extractCalls(ctx: TsContext, units: Units | null, unitEntries: Entry[], { isTest }: { isTest: (f: string) => boolean | undefined }): Calls {
  const { ts, checker, sources, declOfNode, symbolTarget, lineOf, rel, sym, aliased, importOf, text, calleeText } = ctx;
  const services = new Set((units?.services ?? []).map((s) => s.id));
  const layerIds = new Set((units?.layers ?? []).map((l) => l.id));
  const yielded = new Set((units?.externals ?? []).map((e) => e.name));
  const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isConstructorDeclaration(n);
  const unwrap = (n: any): any => { while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) || ts.isSatisfiesExpression(n))) n = n.expression; return n; };
  const containsFn = (n: any, d = 0): boolean => {
    n = unwrap(n);
    if (!n || d > 6) return false;
    if (isFn(n)) return true;
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) return containsFn(n.expression, d + 1) || (n.arguments ?? []).some((a: ts.Node) => containsFn(a, d + 1));
    if (ts.isPropertyAccessExpression(n)) return containsFn(n.expression, d + 1);
    if (ts.isObjectLiteralExpression(n)) return n.properties.some((p: ts.Node) => (ts.isPropertyAssignment(p) ? containsFn(p.initializer, d + 1) : ts.isMethodDeclaration(p)));
    if (ts.isArrayLiteralExpression(n)) return n.elements.some((e: ts.Node) => containsFn(e, d + 1));
    return false;
  };
  const lookup = serviceLookup(ctx, services);
  const serviceOf = (expr: any): string | null => { const r = lookup(unwrap(expr)); return r?.kind === "service" ? r.id : null; };
  const rootOf = (e: any): any => { e = unwrap(e); while (e && (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) || ts.isElementAccessExpression(e))) e = unwrap(e.expression); return e; };

  const serviceMembers = new Map<string, ts.TypeElement[]>();
  for (const sv of units?.services ?? []) {
    const members: ts.TypeElement[] = [];
    serviceMembers.set(sv.id, members);
    const sf = sources.find(([f]) => f === sv.file)?.[1];
    const cls = sf?.statements.find((st) => declOfNode.get(st) === sv.id);
    const ext = cls && ts.isClassDeclaration(cls) ? cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0] : null;
    let call: any = ext?.expression;
    while (call && ts.isCallExpression(call) && !call.typeArguments?.length) call = call.expression;
    const parts = (t: ts.TypeNode): ts.TypeNode[] => (ts.isIntersectionTypeNode(t) ? t.types.flatMap(parts) : ts.isParenthesizedTypeNode(t) ? parts(t.type) : [t]);
    for (const ta of (call?.typeArguments ?? []).flatMap(parts)) {
      if (ts.isTypeLiteralNode(ta)) members.push(...ta.members);
      if (!ts.isTypeReferenceNode(ta)) continue;
      const t = aliased(sym(ts.isQualifiedName(ta.typeName) ? ta.typeName.right : ta.typeName));
      const d = t?.declarations?.find((x): x is ts.InterfaceDeclaration | ts.TypeAliasDeclaration => ts.isInterfaceDeclaration(x) || ts.isTypeAliasDeclaration(x));
      if (d && ctx.fileSet.has(rel(d.getSourceFile().fileName))) members.push(...(ts.isInterfaceDeclaration(d) ? d.members : ts.isTypeLiteralNode(d.type) ? d.type.members : []));
    }
  }

  const returns = (fn: ts.Node): ts.Expression[] => {
    const out: ts.Expression[] = [];
    const walk = (x: ts.Node) => { if (ts.isReturnStatement(x) && x.expression) out.push(x.expression); else if (!isFn(x)) ts.forEachChild(x, walk); };
    ts.forEachChild(fn, walk);
    return out;
  };
  const factories = (n: ts.Node): ts.Identifier[] => {
    const x = unwrap(n);
    if (ts.isYieldExpression(x)) return x.expression ? factories(x.expression) : [];
    if (ts.isIdentifier(x)) {
      const d = aliased(sym(x))?.valueDeclaration;
      return d && ts.isVariableDeclaration(d) && d.initializer && ts.isYieldExpression(unwrap(d.initializer)) ? factories(d.initializer) : [x];
    }
    if (!ts.isCallExpression(x)) return [];
    const gen = /^Effect\.(gen|fn\w*)$/.test(calleeText(x)) ? x.arguments.find(isFn) : undefined;
    return gen ? returns(gen).flatMap(factories) : factories(x.expression);
  };
  const madeBy = new Map<ts.Node, string>();
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    const find = (n: ts.Node) => {
      if (ts.isCallExpression(n) && /^Layer\.(effect|scoped|sync)$/.test(calleeText(n)) && n.arguments[1]) {
        const svc = serviceOf(n.arguments[0]);
        if (svc) for (const id of factories(n.arguments[1])) {
          const d = aliased(sym(id))?.valueDeclaration;
          if (d && ts.isVariableDeclaration(d) && d.initializer) madeBy.set(unwrap(d.initializer), svc);
        }
      }
      ts.forEachChild(n, find);
    };
    find(sf);
  }

  const scopes: Record<string, Scope> = {}, scopeOfNode = new Map<ts.Node, string>(), impls: Record<string, Record<string, any[]>> = {};
  const addScope = (node: any, name: string, parent: string | null, extra: Partial<Scope> = {}) => {
    const sf = node.getSourceFile(), file = rel(sf.fileName);
    let id = declOfNode.get(node) ?? (parent ? `${parent}.${name}` : `${file}#${name}`);
    if (scopes[id]) id += `@${lineOf(sf, node.getStart(sf))}`;
    const init = ts.isVariableDeclaration(node) ? node.initializer : ts.isVariableStatement(node) ? node.declarationList.declarations[0]?.initializer : ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) ? node.initializer : undefined;
    const fn = isFn(node) || (init ? containsFn(init) : false) || undefined;
    scopes[id] = { id, file, name: id.split("#")[1], start: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.getEnd()), parent: parent ?? undefined, fn, ...extra };
    scopeOfNode.set(node, id);
    return id;
  };
  const nameOf = (n: any): string | null => (n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isPrivateIdentifier(n)) ? n.text : null);
  type Owner = { kind: "service" | "contract"; id: string };
  const service = (id: string | null): Owner | null => (id ? { kind: "service", id } : null);
  const outer = (n: ts.Node) => { let p: any = n.parent; while (p && (ts.isParenthesizedExpression(p) || ts.isSatisfiesExpression(p) || ts.isAsExpression(p))) p = p.parent; return p; };
  const libraryImport = (s: ts.Symbol | undefined) => { const imp = importOf(s); return imp?.external && !FRAMEWORK.test(imp.spec) ? imp.spec : null; };
  const libraryCall = (n: ts.Node | undefined): n is ts.CallExpression | ts.NewExpression => {
    if (!n || !(ts.isCallExpression(n) || ts.isNewExpression(n))) return false;
    const r = rootOf(n.expression);
    return !!(r && ts.isIdentifier(r) && libraryImport(sym(r)));
  };
  const contractOf = (call: ts.CallExpression | ts.NewExpression): Owner | null => {
    if (!libraryCall(call)) return null;
    for (const a of call.arguments ?? []) {
      const x = rootOf(a);
      const s = x && ts.isIdentifier(x) ? aliased(sym(x)) : undefined;
      const d = s?.valueDeclaration;
      const t = d && ts.isVariableDeclaration(d) && libraryCall(unwrap(d.initializer)) ? declOfNode.get(d) ?? declOfNode.get(d.parent.parent) : undefined;
      if (t && !layerIds.has(t)) return { kind: "contract", id: `${CONTRACT_DISPATCH_PREFIX}${t}` };
    }
    return null;
  };
  const returnedBy = (obj: ts.Node): ts.FunctionLikeDeclaration | null => {
    const p = outer(obj);
    let fn: any = ts.isReturnStatement(p) ? p.parent : ts.isArrowFunction(p) && unwrap(p.body) === obj ? p : null;
    while (fn && !isFn(fn)) fn = fn.parent;
    return fn;
  };
  const implOf = (obj: ts.Node): Owner | null => {
    const p = outer(obj);
    if (ts.isCallExpression(p)) {
      const c = calleeText(p);
      if (/\.of$/.test(c) && ts.isPropertyAccessExpression(p.expression)) return service(serviceOf(p.expression.expression));
      if (/^(Layer\.(succeed|sync)|Context\.(add|make)|Effect\.provideService)$/.test(c) && p.arguments[1] === obj) return service(serviceOf(p.arguments[0]));
      return contractOf(p);
    }
    const fn = returnedBy(obj);
    if (!fn) return null;
    let call: any = fn.parent;
    if (madeBy.has(call)) return service(madeBy.get(call)!);
    if (ts.isCallExpression(call) && /^Effect\.(gen|fn\w*)$/.test(calleeText(call))) call = call.parent;
    if (ts.isCallExpression(call) && /^Layer\.(effect|scoped|sync)$/.test(calleeText(call))) return service(serviceOf(call.arguments[0]));
    return ts.isCallExpression(call) ? contractOf(call) : null;
  };
  const libraryArg = (obj: ts.Node): { call: ts.CallExpression | ts.NewExpression; first: boolean } | null => {
    const p = outer(obj);
    if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent)) return libraryArg(p.parent);
    if (!(ts.isCallExpression(p) || ts.isNewExpression(p)) || !p.arguments?.includes(obj as ts.Expression)) return null;
    const r = rootOf(p.expression);
    if (!r || !ts.isIdentifier(r)) return null;
    const s = sym(r);
    const imp = importOf(s);
    const arg = { call: p, first: p.arguments[0] === obj };
    if (imp) return imp.external ? arg : null;
    return !symbolTarget(s) && !s?.declarations?.length ? arg : null;
  };
  const defined = new Map<ts.Node, { system: string; handlers: string[]; text: string; name?: string }>();
  const definedMembers = new Map<ts.Node, { key: string; scope: string; fn: ts.Node }[]>();
  const nextOf = (members: { key: string; scope: string; fn: ts.Node }[]) => {
    const scopeOfKey = new Map(members.map((m) => [m.key, m.scope]));
    const next: { from: string; fn: ts.Node; at: ts.Node; to: string; when: Guard[] }[] = [];
    for (const { fn, scope } of members) {
      if (!isFn(fn)) continue;
      const p = fn.parameters[0]?.name;
      const param = p && ts.isIdentifier(p) ? p.text : null;
      const tag = (subject: ts.Node, lits: ts.Node[], is: boolean): Guard[] => {
        const field = param ? unwrap(subject).getText().replace(/\?\./g, ".").match(new RegExp(`^${param}\\.([\\w.]+)$`))?.[1] : undefined;
        return field && lits.length && lits.every((l) => ts.isStringLiteralLike(unwrap(l))) ? [{ field, values: lits.map((l) => unwrap(l).text), is }] : [];
      };
      const test = (e: any, is: boolean): Guard[] => {
        e = unwrap(e);
        if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) return test(e.operand, !is);
        if (!ts.isBinaryExpression(e)) return [];
        const k = e.operatorToken.kind, eq = k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.EqualsEqualsToken;
        if (!eq && k !== ts.SyntaxKind.ExclamationEqualsEqualsToken && k !== ts.SyntaxKind.ExclamationEqualsToken) return [];
        return ts.isStringLiteralLike(e.right) ? tag(e.left, [e.right], eq === is) : tag(e.right, [e.left], eq === is);
      };
      const guards = (n: ts.Node): Guard[] => {
        const out: Guard[] = [];
        for (let c: ts.Node = n, up: any = n.parent; c !== fn; c = up, up = up.parent) {
          if (ts.isIfStatement(up) && c !== up.expression) out.push(...test(up.expression, c === up.thenStatement));
          else if (ts.isConditionalExpression(up) && c !== up.condition) out.push(...test(up.condition, c === up.whenTrue));
          else if ((ts.isCaseClause(up) && c !== up.expression) || ts.isDefaultClause(up)) {
            const clauses: ts.CaseOrDefaultClause[] = [...up.parent.clauses], at = clauses.indexOf(up);
            let first = at;
            while (first > 0 && !clauses[first - 1].statements.length) first--;
            const labels = (xs: ts.CaseOrDefaultClause[]) => xs.flatMap((x) => (ts.isCaseClause(x) ? [x.expression] : []));
            const falls = clauses.slice(first, at + 1);
            out.push(...(falls.some(ts.isDefaultClause) ? tag(up.parent.parent.expression, labels(clauses.filter((x) => !falls.includes(x))), false) : tag(up.parent.parent.expression, labels(falls), true)));
          }
        }
        return out;
      };
      const handedOn = (lit: ts.Node): boolean => {
        let c: ts.Node = lit, up: any = lit.parent;
        while (ts.isParenthesizedExpression(up) || ts.isAsExpression(up) || ts.isSatisfiesExpression(up) || (ts.isConditionalExpression(up) && c !== up.condition)) { c = up; up = up.parent; }
        return ((ts.isPropertyAssignment(up) || ts.isVariableDeclaration(up)) && up.initializer === c) || ts.isReturnStatement(up) || (ts.isArrowFunction(up) && up.body === c);
      };
      const pick = (lit: ts.Node, at: ts.Node) => {
        const to = ts.isStringLiteralLike(lit) && handedOn(lit) ? scopeOfKey.get(lit.text) : undefined;
        if (to && to !== scope && !next.some((x) => x.from === scope && x.to === to && x.at === at)) next.push({ from: scope, fn, at, to, when: guards(at) });
      };
      const literals = (n: ts.Node, at: ts.Node): void => { pick(n, at); ts.forEachChild(n, (c) => literals(c, at)); };
      const find = (n: ts.Node): void => {
        const d = ts.isIdentifier(n) ? sym(n)?.valueDeclaration : undefined;
        if (d && ts.isVariableDeclaration(d) && (d.pos < fn.pos || d.end > fn.end) && d.initializer && !containsFn(d.initializer) && ctx.fileSet.has(rel(d.getSourceFile().fileName))) literals(d.initializer, n);
        pick(n, n);
        ts.forEachChild(n, find);
      };
      ts.forEachChild(fn, find);
    }
    return next;
  };
  const libraryTyped = (obj: ts.Node) => {
    const p = outer(obj);
    const t = ts.isVariableDeclaration(p) ? p.type : returnedBy(obj)?.type;
    const name = t && ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) ? t.typeName : null;
    const system = name && libraryImport(sym(name));
    return system ? { system, name: name.text } : null;
  };
  const ifaceImpls: Record<string, Record<string, string[]>> = {};
  const objectMembers: { obj: ts.ObjectLiteralExpression; member: string; scope: string }[] = [];
  const ifaceKey = (d: ts.InterfaceDeclaration | ts.TypeAliasDeclaration) => { const f = rel(d.getSourceFile().fileName); return ctx.fileSet.has(f) && d.name ? `${f}#${d.name.text}` : null; };
  const ifaceOfObject = (obj: ts.Expression) => {
    const t = checker.getContextualType(obj);
    const s = t?.aliasSymbol ?? t?.getSymbol?.();
    const d = s?.declarations?.find((x): x is ts.InterfaceDeclaration | ts.TypeAliasDeclaration => ts.isInterfaceDeclaration(x) || ts.isTypeAliasDeclaration(x));
    return d ? ifaceKey(d) : paramIface(obj);
  };
  const parametersOf = (d: ts.Node | undefined): readonly ts.ParameterDeclaration[] | undefined => {
    if (!d) return undefined;
    if (isFn(d) || ts.isMethodSignature(d) || ts.isFunctionTypeNode(d)) return d.parameters;
    if ((ts.isPropertySignature(d) || ts.isVariableDeclaration(d)) && d.type) return parametersOf(d.type);
    if (!ts.isVariableDeclaration(d) || !d.initializer) return undefined;
    let found: ts.Node | undefined;
    const find = (n: ts.Node) => { if (!found && isFn(n)) found = n; else if (!found) ts.forEachChild(n, find); };
    find(d.initializer);
    return parametersOf(found);
  };
  const typeBinding = (t: any): Binding | null => {
    if (!t) return null;
    if (ts.isParenthesizedTypeNode(t)) return typeBinding(t.type);
    if (ts.isUnionTypeNode(t) || ts.isIntersectionTypeNode(t)) { for (const x of t.types) { const b = typeBinding(x); if (b) return b; } return null; }
    if (ts.isIndexedAccessTypeNode(t)) return ts.isLiteralTypeNode(t.indexType) && (t.indexType.literal as ts.StringLiteral).text === "Service" ? typeBinding(t.objectType) : null;
    if (ts.isTypeQueryNode(t)) { const r = ts.isQualifiedName(t.exprName) ? t.exprName.left : t.exprName; return ts.isIdentifier(r) ? nameBinding(r) : null; }
    if (ts.isTypeReferenceNode(t)) {
      const n = ts.isQualifiedName(t.typeName) ? t.typeName.right : t.typeName;
      return nameBinding(n, ts.isQualifiedName(t.typeName) ? t.typeName.left : null);
    }
    return null;
  };
  const nameBinding = (n: any, left?: any): Binding | null => {
    const s = sym(n);
    const svc = symbolTarget(s);
    if (svc && services.has(svc)) return { kind: "service", service: svc };
    const spec = libraryImport(left && ts.isIdentifier(left) ? sym(left) : s);
    if (spec && CLIENT_TYPE.test(n.text)) return { kind: "client", client: spec, key: `${spec}:${n.text}` };
    return null;
  };
  const parameterType = (call: ts.CallExpression, i: number) => {
    const callee = unwrap(call.expression);
    const s = aliased(sym(ts.isPropertyAccessExpression(callee) ? callee.name : callee));
    const r = !s?.declarations?.length && ts.isPropertyAccessExpression(callee) ? unwrap(callee.expression) : null;
    const b = r && ts.isIdentifier(r) ? bindingOf(r) : null;
    const d = b?.kind === "service" ? serviceMembers.get(b.service)?.find((m) => nameOf(m.name) === callee.name.text) : s?.declarations?.[0];
    return parametersOf(d)?.[i]?.type;
  };
  const paramIface = (obj: ts.Expression): string | null => {
    let p: any = obj.parent;
    while (p && ts.isParenthesizedExpression(p)) p = p.parent;
    if (!ts.isCallExpression(p)) return null;
    const type = parameterType(p, p.arguments.indexOf(obj));
    if (!type || !ts.isTypeReferenceNode(type)) return null;
    const ts2 = aliased(sym(ts.isQualifiedName(type.typeName) ? type.typeName.right : type.typeName));
    const d = ts2?.declarations?.find((x): x is ts.InterfaceDeclaration | ts.TypeAliasDeclaration => ts.isInterfaceDeclaration(x) || ts.isTypeAliasDeclaration(x));
    return d ? ifaceKey(d) : null;
  };
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    const visit = (n: any, parent: string | null) => {
      let here = parent;
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (!parent || containsFn(n.initializer))) {
        const v = unwrap(n.initializer);
        const holdsFn = isFn(v) || (ts.isCallExpression(v) && !ts.isAwaitExpression(n.initializer) && HOLDS_FN.test(calleeText(v)));
        here = addScope(n, n.name.text, parent, parent && !holdsFn ? { inline: true } : {});
      }
      else if (ts.isFunctionDeclaration(n) && n.name) here = addScope(n, n.name.text, parent);
      else if (ts.isClassDeclaration(n) && n.name) here = addScope(n, n.name.text, parent);
      else if ((ts.isMethodDeclaration(n) || ts.isPropertyDeclaration(n) || ts.isGetAccessorDeclaration(n)) && ts.isClassLike(n.parent) && nameOf(n.name) && (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || n.initializer)) here = addScope(n, nameOf(n.name)!, parent);
      else if ((ts.isPropertyAssignment(n) || ts.isMethodDeclaration(n)) && ts.isObjectLiteralExpression(n.parent) && nameOf(n.name) && (ts.isMethodDeclaration(n) || containsFn(n.initializer)) && parent) {
        const owner = implOf(n.parent);
        const svc = owner?.kind === "service" ? owner.id : null;
        const arg = svc ? null : libraryArg(n.parent);
        const fnMember = ts.isMethodDeclaration(n) || isFn(unwrap(n.initializer));
        const typed = fnMember && !owner && !arg ? libraryTyped(n.parent) : null;
        const system = typed?.system ?? (arg?.first && fnMember && libraryCall(arg.call) ? libraryImport(sym(rootOf(arg.call.expression))) : null);
        const handedTo = typed ? n.parent : system ? arg!.call : null;
        const lib = !!arg && !handedTo;
        here = addScope(n, nameOf(n.name)!, parent, lib ? { inline: true } : {});
        if (handedTo) {
          const name = n.parent.properties.find((p: ts.ObjectLiteralElementLike): p is ts.PropertyAssignment & { initializer: ts.StringLiteralLike } => ts.isPropertyAssignment(p) && nameOf(p.name) === "name" && ts.isStringLiteralLike(p.initializer))?.initializer.text;
          (defined.get(handedTo) ?? defined.set(handedTo, { system: system!, handlers: [], text: typed?.name ?? text(unwrap(arg!.call.expression)), ...(name ? { name } : {}) }).get(handedTo)!).handlers.push(here!);
          (definedMembers.get(handedTo) ?? definedMembers.set(handedTo, []).get(handedTo)!).push({ key: nameOf(n.name)!, scope: here!, fn: ts.isMethodDeclaration(n) ? n : unwrap(n.initializer) });
        }
        if (svc) ((impls[svc] ??= {})[nameOf(n.name)!] ??= []).push(here!);
        else if (owner) ((ifaceImpls[owner.id] ??= {})[nameOf(n.name)!] ??= []).push(here!);
        else if (!lib) objectMembers.push({ obj: n.parent, member: nameOf(n.name)!, scope: here! });
      } else if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent) && nameOf(n.name) && parent && (ts.isCallExpression(unwrap(n.initializer)) || ts.isIdentifier(unwrap(n.initializer)))) {
        const owner = implOf(n.parent);
        const svc = owner?.kind === "service" ? owner.id : null;
        const v = unwrap(n.initializer);
        if (svc) ((impls[svc] ??= {})[nameOf(n.name)!] ??= []).push({ callee: ts.isCallExpression(v) ? unwrap(v.expression) : v });
      } else if (ts.isShorthandPropertyAssignment(n) && parent) {
        const owner = implOf(n.parent);
        const svc = owner?.kind === "service" ? owner.id : null;
        const t = svc ? checker.getShorthandAssignmentValueSymbol(n)?.valueDeclaration : undefined;
        if (t) ((impls[svc!] ??= {})[n.name.text] ??= []).push({ node: t });
      } else if (!parent && declOfNode.has(n) && !ts.isVariableStatement(n)) here = addScope(n, declOfNode.get(n)!.split("#")[1], null);
      ts.forEachChild(n, (c: ts.Node) => visit(c, here));
    };
    for (const st of sf.statements) {
      if (ts.isVariableStatement(st)) {
        const one = st.declarationList.declarations.length === 1 && declOfNode.has(st);
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) continue;
          const id = addScope(one ? st : d, d.name.text, null);
          if (one) scopeOfNode.set(d, id);
          ts.forEachChild(d, (c) => visit(c, id));
        }
      } else visit(st, null);
    }
  }

  const keyAt = (n: ts.Node) => `${rel(n.getSourceFile().fileName)}:${lineOf(n.getSourceFile(), n.getStart())}`;
  const yieldedBinding = (y: ts.Node | undefined, at: ts.Node): Binding | null => {
    const r = y && ts.isYieldExpression(y) && y.asteriskToken && y.expression ? lookup(unwrap(y.expression)) : null;
    if (!r) return null;
    return r.kind === "external" ? { kind: "client", client: r.name, key: keyAt(at), store: isStoreName(r.name) } : { kind: "service", service: r.id };
  };
  const bindCache = new Map<ts.Node, Binding | null>();
  const bindingOf = (id: ts.Identifier): Binding | null => {
    const s = sym(id);
    let d: any = s?.valueDeclaration ?? s?.declarations?.[0];
    if (!d) return null;
    if (ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d)) {
      const imp = importOf(s);
      if (!imp?.external) {
        d = aliased(s)?.valueDeclaration;
        if (!d) return null;
      } else return { kind: "imported", imported: imp.spec };
    }
    if (bindCache.has(d)) return bindCache.get(d)!;
    bindCache.set(d, null);
    let b: Binding | null = null;
    if (ts.isVariableDeclaration(d) && d.initializer) {
      const init = unwrap(d.initializer);
      if (ts.isYieldExpression(init) && init.asteriskToken && init.expression) {
        const maker = ts.isIdentifier(unwrap(init.expression)) ? scopeTarget(unwrap(init.expression)) : null;
        b = yieldedBinding(init, d) ?? (maker ? { kind: "made", made: maker } : returnedBinding(unwrap(init.expression)));
      } else if (ts.isNewExpression(init) || ts.isCallExpression(init)) {
        const r = rootOf(init.expression);
        b = (ts.isCallExpression(init) ? returnedBinding(init) : null) ?? yieldedBinding(r, d);
        if (!b) {
          const rb = r && ts.isIdentifier(r) ? bindingOf(r) : null;
          const contract = contractOf(init)?.id;
          if (contract && ifaceImpls[contract] && rb?.kind === "imported") b = { kind: "contract", contract, client: rb.imported, key: keyAt(d) };
          else if (rb?.kind === "imported" && !FRAMEWORK.test(rb.imported) && (ts.isNewExpression(init) || /create|connect|client|init|open|adapter/i.test(text(init.expression)))) b = { kind: "client", client: rb.imported, key: keyAt(d) };
          else if (rb?.kind === "client") b = rb;
        }
      } else if (ts.isPropertyAccessExpression(init) || ts.isIdentifier(init)) {
        const r = rootOf(init);
        if (r && ts.isIdentifier(r) && r !== id) { const rb = bindingOf(r); if (rb?.kind === "client" || rb?.kind === "service") b = rb; }
      }
      if (!b && d.type) b = typeBinding(d.type);
    } else if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && ts.isVariableDeclaration(d.parent.parent) && d.parent.parent.initializer) {
      const init = unwrap(d.parent.parent.initializer);
      const maker = ts.isYieldExpression(init) && init.asteriskToken && init.expression && ts.isIdentifier(unwrap(init.expression)) ? scopeTarget(unwrap(init.expression)) : null;
      const made = maker && `${maker}.${nameOf(d.propertyName ?? d.name)}`;
      if (made && scopes[made]) b = { kind: "made", made };
    } else if (ts.isParameter(d)) b = typeBinding(d.type ?? contextualType(d));
    else if (ts.isPropertyDeclaration(d) && d.type) b = typeBinding(d.type);
    bindCache.set(d, b);
    return b;
  };
  const contextualType = (p: ts.ParameterDeclaration) => {
    const fn = p.parent, call = outer(fn);
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isCallExpression(call)) return undefined;
    const t = parameterType(call, call.arguments.indexOf(fn));
    return t && ts.isFunctionTypeNode(t) ? t.parameters[fn.parameters.indexOf(p)]?.type : undefined;
  };
  let returnDepth = 0;
  const returnedBinding = (call: any): Binding | null => {
    if (!call || !ts.isCallExpression(call) || returnDepth > 3) return null;
    const c = unwrap(call.expression);
    const t = aliased(sym(ts.isPropertyAccessExpression(c) ? c.name : c));
    let fn: any = t?.valueDeclaration;
    if (!fn || !ctx.fileSet.has(rel(fn.getSourceFile().fileName))) return null;
    if (ts.isVariableDeclaration(fn)) { let f: ts.Node | null = null; const find = (n: ts.Node) => { if (!f && isFn(n)) f = n; else if (!f) ts.forEachChild(n, find); }; if (fn.initializer) find(fn.initializer); fn = f; }
    if (!fn || !isFn(fn) || !fn.body) return null;
    const exprs: ts.Expression[] = ts.isBlock(fn.body) ? [] : [fn.body];
    const walk = (n: ts.Node) => { if (ts.isReturnStatement(n) && n.expression) exprs.push(n.expression); if (!isFn(n)) ts.forEachChild(n, walk); };
    if (ts.isBlock(fn.body)) ts.forEachChild(fn.body, walk);
    returnDepth++;
    try {
      for (const e of exprs) {
        const r = rootOf(e);
        let x: any = unwrap(e), ns: string | null = null;
        while (x && !ns && (ts.isCallExpression(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x))) { const l = lookup(x); if (l?.kind === "external" && yielded.has(l.name)) ns = l.name; x = unwrap(x.expression); }
        if (ns) return { kind: "client", client: ns, key: `external:${ns}`, store: isStoreName(ns) };
        const b = r && ts.isIdentifier(r) ? bindingOf(r) : ts.isCallExpression(unwrap(e)) ? returnedBinding(unwrap(e)) : null;
        if (b?.kind === "client" || b?.kind === "service") return b;
      }
    } finally { returnDepth--; }
    return null;
  };
  for (const { obj, member, scope } of objectMembers) { const i = ifaceOfObject(obj); if (i) ((ifaceImpls[i] ??= {})[member] ??= []).push(scope); }
  const paramMember = (root: ts.Identifier, member: string) => {
    const d = sym(root)?.valueDeclaration;
    if (!d || !ts.isParameter(d) || !isFn(d.parent)) return null;
    let up: ts.Node = d.parent;
    while (up && !scopeOfNode.has(up)) up = up.parent;
    if (!up) return null;
    const fnScope = scopeOfNode.get(up)!;
    const i = (d.parent as ts.SignatureDeclaration).parameters.indexOf(d);
    return { iface: `${root.text} (parameter ${i + 1} of ${fnScope.split("#")[1]})`, param: { fn: fnScope, i }, member, decl: keyAt(d) };
  };
  const interfaceOf = (nameNode: ts.Node) => {
    const s = sym(nameNode);
    const d = s?.declarations?.[0];
    if (!d || !(ts.isPropertySignature(d) || ts.isMethodSignature(d))) return null;
    const f = rel(d.getSourceFile().fileName);
    if (!ctx.fileSet.has(f)) return null;
    for (const [service, ms] of serviceMembers) if (ms.includes(d)) return { service };
    let p: any = d.parent;
    while (p && !ts.isInterfaceDeclaration(p) && !ts.isTypeAliasDeclaration(p) && !ts.isClassDeclaration(p) && !ts.isSourceFile(p)) p = p.parent;
    if (!p || ts.isSourceFile(p)) return null;
    const owner = declOfNode.get(p);
    if (owner && services.has(owner)) return { service: owner };
    return { iface: p.name?.text ?? "?", key: p.name ? `${f}#${p.name.text}` : null, file: f, line: lineOf(d.getSourceFile(), d.getStart()) };
  };
  const scopeTarget = (id: ts.Node): string | null => {
    const sid = declTarget(id);
    return sid && !layerIds.has(sid) && !services.has(sid) ? sid : null;
  };
  const declTarget = (id: ts.Node): string | null => {
    const t = aliased(sym(id));
    const d = t?.valueDeclaration ?? t?.declarations?.[0];
    if (!d) return null;
    return scopeOfNode.get(d) ?? (ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) ? scopeOfNode.get(d.parent.parent) : undefined) ?? null;
  };

  const sqlText = (t: ts.TemplateLiteral): string => ts.isNoSubstitutionTemplateLiteral(t) ? t.text : t.head.text + t.templateSpans.map((span) => {
    const d = ts.isIdentifier(span.expression) ? sym(span.expression)?.valueDeclaration : undefined;
    const fragment = d && ts.isVariableDeclaration(d) && d.initializer && ts.isTaggedTemplateExpression(d.initializer) ? d.initializer.template : undefined;
    return (fragment ? sqlText(fragment) : "?") + span.literal.text;
  }).join("");
  const sites: Site[] = [], binds: Calls["binds"] = {}, inputs = new Map<Site, Record<string, string>>(), definitions = new Set<string>();
  const condOf = (n: ts.Node, scopeNode: ts.Node): Cond | undefined => {
    for (let c: ts.Node = n, p: any = n.parent; p && p !== scopeNode; c = p, p = p.parent) {
      const sf = p.getSourceFile();
      if (ts.isIfStatement(p) && c !== p.expression) return { kind: c === p.thenStatement ? "if" : "else", test: p.expression.getText().replace(/\s+/g, " ").slice(0, 80), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isConditionalExpression(p) && c !== p.condition) return { kind: c === p.whenTrue ? "if" : "else", test: p.condition.getText().replace(/\s+/g, " ").slice(0, 80), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isCatchClause(p)) return { kind: "catch", line: lineOf(sf, p.getStart(sf)) };
      if (ts.isCaseClause(p)) return { kind: "case", test: p.expression.getText().slice(0, 80), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isBinaryExpression(p) && c === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) return { kind: p.operatorToken.getText(), test: p.left.getText().replace(/\s+/g, " ").slice(0, 80), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isCallExpression(p) && p.arguments.includes(c as ts.Expression)) {
        const name = ts.isPropertyAccessExpression(p.expression) ? p.expression.name.text : ts.isIdentifier(p.expression) ? p.expression.text : "";
        if (HANDLER.test(name)) return { kind: "handler", test: calleeText(p).slice(0, 60), line: lineOf(sf, p.getStart(sf)) };
      }
    }
    return undefined;
  };
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    const topLevel = `${f}#(top-level)`;
    const add = (n: ts.Node, scope: string, scopeNode: ts.Node, s: Partial<Site> & { via: string }) => {
      const line = lineOf(sf, n.getStart(sf));
      const site: Site = { scope, file: f, line, end: s.end ?? line, text: n.getText().split("\n")[0].trim().slice(0, 80), ...s, cond: condOf(n, scopeNode) };
      sites.push(site);
      const call = outer(n);
      if ((ts.isCallExpression(call) || ts.isNewExpression(call)) && call.arguments?.includes(n as ts.Expression))
        inputs.set(site, Object.fromEntries(call.arguments.map(unwrap).filter(ts.isObjectLiteralExpression).flatMap((o: ts.ObjectLiteralExpression) => o.properties.flatMap((x) => ts.isPropertyAssignment(x) && nameOf(x.name) && ts.isStringLiteralLike(x.initializer) ? [[nameOf(x.name)!, x.initializer.text]] : []))));
    };
    const define = (at: ts.Node, handedTo: ts.Node, owner: string, scopeNode: ts.Node) => {
      const definition = defined.get(handedTo)!;
      add(at, owner, scopeNode, { via: "define", ...definition });
      definitions.add(owner);
      for (const x of nextOf(definedMembers.get(handedTo)!)) add(x.at, x.from, x.fn, { via: "next", to: x.to, system: definition.system, ...(x.when.length ? { when: x.when } : {}) });
    };
    const visit = (n: any, scope: string | null, scopeNode: ts.Node) => {
      if (scopeOfNode.has(n)) { scope = scopeOfNode.get(n)!; scopeNode = n; }
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
      const owner = scope ?? topLevel;
      const handedOver: ts.Node[] = ts.isCallExpression(n) || ts.isNewExpression(n) ? (n.arguments ?? []).filter((a: ts.Node) => { const v = unwrap(a); return isFn(v) || ts.isIdentifier(v) || (ts.isCallExpression(v) && HOLDS_FN.test(calleeText(v))); }) : [];
      ts.forEachChild(n, (c: ts.Node) => { if (!handedOver.includes(c)) visit(c, scope, scopeNode); });
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const contract = ts.isVariableDeclaration(scopeNode) && unwrap(scopeNode.initializer) === n ? contractOf(n)?.id : null;
        if (contract && Object.keys(ifaceImpls[contract] ?? {}).every((m) => m === FUNCTION_PARAMETER_MEMBER) && (n.arguments ?? []).some((a: ts.Node) => containsFn(a)))
          ((ifaceImpls[contract] ??= {})[FUNCTION_PARAMETER_MEMBER] ??= []).push(scope!);
        const callee = unwrap(n.expression);
        const definition = defined.get(n);
        if (definition) define(callee, n, owner, scopeNode);
        const tcall = ts.isIdentifier(callee) ? declTarget(callee) : ts.isPropertyAccessExpression(callee) ? declTarget(callee.name) : null;
        const args: Bind["args"] = [];
        if (tcall) (n.arguments ?? []).forEach((a: any, i: number) => {
          a = unwrap(a);
          const fnArg = ts.isIdentifier(a) || ts.isPropertyAccessExpression(a) ? scopeTarget(ts.isIdentifier(a) ? a : a.name) : null;
          const members = ts.isObjectLiteralExpression(a) ? Object.fromEntries(a.properties.filter((p) => scopeOfNode.has(p) && nameOf(p.name)).map((p) => [nameOf(p.name)!, scopeOfNode.get(p)!])) : {};
          args[i] = fnArg && scopes[fnArg]?.fn ? { [FUNCTION_PARAMETER_MEMBER]: fnArg } : Object.keys(members).length ? members : null;
        });
        if (args.some(Boolean)) (binds[tcall!] ??= []).push({ scope: owner, file: f, line: lineOf(sf, n.getStart(sf)), args });
        if (ts.isIdentifier(callee)) {
          const t = scopeTarget(callee);
          const pm = t ? null : paramMember(callee, FUNCTION_PARAMETER_MEMBER);
          if (t) add(callee, owner, scopeNode, { via: "call", to: t, text: callee.text });
          else if (pm) add(callee, owner, scopeNode, { via: "dynamic", ...pm, text: callee.text });
          else if (callee.text === "fetch" && !sym(callee)?.declarations?.length) add(n, owner, scopeNode, { via: "external", system: "fetch (HTTP)", text: "fetch(" });
        } else if (ts.isPropertyAccessExpression(callee)) {
          const t = scopeTarget(callee.name);
          const iface = t ? null : interfaceOf(callee.name);
          const root = rootOf(callee);
          const b = root && ts.isIdentifier(root) ? bindingOf(root) : yieldedBinding(root, callee);
          const member = root && unwrap(callee.expression) === root ? callee.name.text : null;
          const chain = callee.getText().replace(/\s+/g, "");
          const pm = !t && !iface && !b && member ? paramMember(root, member) : null;
          const made = !t && b?.kind === "made" && member && scopes[`${b.made}.${member}`] ? `${b.made}.${member}` : null;
          const contract = !t && b?.kind === "contract" && member && ifaceImpls[b.contract]?.[member] ? b : null;
          if (t) add(callee, owner, scopeNode, { via: "call", to: t, text: chain });
          else if (contract) {
            const contractId = contract.contract.slice(CONTRACT_DISPATCH_PREFIX.length);
            const contractDecl = scopes[contractId];
            add(callee, owner, scopeNode, { via: "dynamic", iface: `${contractDecl?.name ?? contractId} (served through ${contract.client})`, ifaceKey: contract.contract, member: member!, decl: contractDecl ? `${contractDecl.file}:${contractDecl.start}` : "", text: chain });
          } else if (made) add(callee, owner, scopeNode, { via: "call", to: made, text: chain });
          else if (pm) add(callee, owner, scopeNode, { via: "dynamic", ...pm, text: chain });
          else if (b?.kind === "service" && (member || iface?.service)) add(callee, owner, scopeNode, { via: "service", service: b.service, member: member ?? callee.name.text, text: chain });
          else if (iface?.service) add(callee, owner, scopeNode, { via: "service", service: iface.service, member: callee.name.text, text: chain });
          else if (iface) add(callee, owner, scopeNode, { via: "dynamic", iface: iface.iface, ifaceKey: iface.key ?? undefined, member: callee.name.text, decl: `${iface.file}:${iface.line}`, text: chain });
          else if ((b?.kind === "client" || b?.kind === "contract") && !DATA_METHOD.test(callee.name.text)) {
            const handlers = (n.arguments ?? []).flatMap((a: ts.Node) => { const x = rootOf(a); const id = x && ts.isIdentifier(x) ? scopeTarget(x) : null; return id && scopes[id]?.fn ? [id] : []; });
            add(callee, owner, scopeNode, handlers.length
              ? { via: "register", system: b.client, bind: b.key, handlers, member: callee.name.text, text: chain }
              : { via: "external", system: b.client, bind: b.key, store: (b.kind === "client" && b.store) || isStoreName(b.client) || undefined, text: chain });
          }
        }
      } else if (ts.isObjectLiteralExpression(n) && defined.has(n)) {
        define(n, n, owner, scopeNode);
      } else if (ts.isTaggedTemplateExpression(n)) {
        const r = rootOf(n.tag);
        const b = r && ts.isIdentifier(r) ? bindingOf(r) : null;
        const q = sqlOf(sqlText(n.template));
        if (q && (b?.kind === "client" || b?.kind === "imported")) add(n, owner, scopeNode, { via: "sql", system: b.kind === "client" ? b.client : b.imported, ...q, end: lineOf(sf, n.getEnd()), text: q.keyword });
      } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && !(ts.isCallExpression(n.parent) && unwrap(n.parent.expression) === n)) {
        const b = bindingOf(n.expression);
        if (b?.kind === "service") add(n, owner, scopeNode, { via: "service", service: b.service, member: n.name.text, text: n.getText() });
        else if (b?.kind === "client" && !DATA_METHOD.test(n.name.text) && (ts.isCallExpression(n.parent) && n.parent.arguments.includes(n))) add(n, owner, scopeNode, { via: "external", system: b.client, bind: b.key, store: b.store || isStoreName(b.client) || undefined, text: n.getText() });
      } else if (ts.isIdentifier(n) && n.parent && !(ts.isCallExpression(n.parent) && n.parent.expression === n) && !(ts.isNewExpression(n.parent) && n.parent.expression === n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !("name" in n.parent && n.parent.name === n) && !ts.isPropertyAssignment(n.parent)) {
        const t = scopeTarget(n);
        if (t && t !== owner) add(n, owner, scopeNode, { via: "call", to: t, ref: true, text: n.text });
      }
      for (const c of handedOver) visit(c, scope, scopeNode);
    };
    visit(sf, null, sf);
  }

  const entries = unitEntries.map((e) => {
    const sf = sources.find(([f]) => f === e.file)?.[1];
    let best: ts.Node | null = null;
    const walk = (n: ts.Node) => {
      if ((ts.isCallExpression(n)) && lineOf(sf!, n.getStart(sf)) === e.line && (!best || n.getEnd() - n.getStart(sf) > best.getEnd() - best.getStart(sf))) best = n;
      ts.forEachChild(n, walk);
    };
    if (sf) walk(sf);
    return { ...e, end: best ? lineOf(sf!, (best as ts.Node).getEnd()) : e.line };
  });
  for (const m of Object.values(impls)) for (const [k, v] of Object.entries(m)) m[k] = [...new Set(v.map((x) => (typeof x === "string" ? x : x.node ? scopeOfNode.get(x.node) : scopeTarget(ts.isPropertyAccessExpression(x.callee) ? x.callee.name : x.callee))).filter((x): x is string => !!x))];
  for (const m of Object.values(ifaceImpls)) for (const k of Object.keys(m)) m[k] = [...new Set(m[k])];
  const contractName = (key: string) => scopes[key.slice(CONTRACT_DISPATCH_PREFIX.length)].name;
  for (const [key, members] of Object.entries(ifaceImpls)) if (key.startsWith(CONTRACT_DISPATCH_PREFIX))
    for (const [m, hs] of Object.entries(members)) for (const h of hs)
      entries.push({ kind: "handler", label: m === FUNCTION_PARAMETER_MEMBER ? contractName(key) : `${contractName(key)}.${m}`, file: scopes[h].file, line: scopes[h].start, end: scopes[h].end, unit: h });
  for (const s of sites) if (s.via === "define" && s.name) entries.push({ kind: "handler", label: s.name, file: s.file, line: s.line, end: s.line, unit: s.scope });
  for (let i = sites.length - 1; i >= 0; i--) {
    const { param, member } = sites[i];
    if (param && !paramTargets(binds, param, member!).length) sites.splice(i, 1);
  }
  for (const [site, input] of inputs) if (Object.keys(input).length && callTargets(impls, site).some((t) => definitions.has(t))) site.input = input;
  return { scopes, sites, impls, ifaceImpls, entries, binds };
}

export type PythonCalls = Omit<Calls, "sites" | "impls" | "binds"> & { sites: (Site & { sql?: string })[] };

export const withPythonCalls = (calls: Calls | null, py: PythonCalls): Calls => {
  const sites = py.sites.flatMap(({ sql, ...s }): Site[] => {
    if (sql === undefined) return [s];
    const q = sqlOf(sql);
    return q ? [{ ...s, ...q, text: q.keyword }] : [];
  });
  if (!calls) return { ...py, impls: {}, binds: {}, sites };
  return { ...calls, scopes: { ...calls.scopes, ...py.scopes }, sites: [...calls.sites, ...sites], ifaceImpls: { ...calls.ifaceImpls, ...py.ifaceImpls }, entries: [...calls.entries, ...py.entries] };
};
