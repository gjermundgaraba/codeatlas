import type ts from "typescript";
import type * as Types from "effect/Types";
import { CONTRACT_DISPATCH_PREFIX, FUNCTION_PARAMETER_MEMBER, tableName, type Bind, type CallEntry, type Calls, type Cond, type EarlyExit, type Guard, type Param, type Scope, type At, type PythonCalls, type Site, type SiteBody, type LineSpan } from "../schema.ts";
import { callTargets, paramTargets } from "../calls.ts";
import type { TsContext } from "./ts.ts";

export type ServiceRef = { kind: "service"; id: string } | { kind: "external"; name: string; module: string };

export interface Framework {
  runtime: RegExp;
  holdsFn: RegExp;
  handler: RegExp;
  services: ReadonlyMap<string, readonly ts.TypeElement[]>;
  shapes: ReadonlyMap<ts.Node, string>;
  wired: ReadonlySet<string>;
  serviceOf: (expr: ts.Expression | ts.EntityName) => ServiceRef | null;
  implemented: (obj: ts.ObjectLiteralExpression) => string | null;
}

const NOTHING = /(?!)/;
export const noFramework: Framework = { runtime: NOTHING, holdsFn: NOTHING, handler: NOTHING, services: new Map(), shapes: new Map(), wired: new Set(), serviceOf: () => null, implemented: () => null };

type Binding =
  | { kind: "service"; service: string }
  | { kind: "client"; client: string; key: string }
  | { kind: "imported"; imported: string }
  | { kind: "made"; made: string }
  | { kind: "contract"; contract: string; client: string; key: string };

const RUNTIME = /^(node:|react$|react-dom|@types\/|tslib$)/;
const STORE = /sql|\bdb\b|database|redis|\bkv\b|mongo|prisma|drizzle|knex|kysely|postgres|\bpg\b|mysql|sqlite|dynamo|firestore|storage|cache/i;
const CLIENT_TYPE = /(Client|Adapter|Harness|Runtime|Api|API|Sdk|SDK|Connection|Pool|Session|Conversation|Bus|Queue|Broker|Bot|Server|Socket|Transport|Store|Database|Db|Cache|Octokit|Agent)$/;
const IN_PROCESS_METHOD = /^(map|filter|join|find|findIndex|forEach|reduce|some|every|includes|slice|splice|push|pop|shift|concat|sort|flat|flatMap|keys|values|entries|toString|trim|split|replace|startsWith|endsWith|indexOf|at|then|catch|finally|pipe|\$?(withT|t)ransaction)$/;
const HANDLER = /^(catch\w*|onError|retry\w*)$/;
const HTTP_VERB = /^(get|post|put|patch|delete|del|head|options)$/i;
const LOOKUP_METHOD = /^(get|list|find|read|search|lookup|describe|count)(?![A-Za-z]*(And|Or)[A-Z])([A-Z]\w*)?$/;
const SUBSET_TYPE = /^(Pick|Omit|Partial|Required|Readonly)$/;

const isStoreName = (s: string) => STORE.test(s);
const topLevelOf = (f: string) => `${f}#(top-level)`;
const byMember = <T>(rec: Record<string, Record<string, T[]>>, key: string, member: string) => ((rec[key] ??= Object.create(null))[member] ??= []);

const TABLE = String.raw`((?:["\`]?\w+["\`]?\.)*["\`]?\w+)`;

const sqlOf = (q: string) => {
  const kw = q.match(/\b(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|SELECT|WITH|CREATE|REPLACE\s+INTO)\b/i);
  if (!kw) return null;
  const writes = [...q.matchAll(new RegExp(String.raw`(?:\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|DELETE\s+FROM)|(?:^|[;(])\s*UPDATE(?:\s+OR\s+\w+)?)\s+${TABLE}`, "gi"))].map((m) => tableName(m[1]));
  const reads = [...q.matchAll(new RegExp(String.raw`\b(?:FROM|JOIN)\s+${TABLE}`, "gi"))].map((m) => tableName(m[1]));
  if (!writes.length && !reads.length) return null;
  const from = q.match(new RegExp(String.raw`\bSELECT\b[\s\S]*?\bFROM\s+${TABLE}`, "i"))?.[1];
  return { from: from && tableName(from), writes: [...new Set(writes)], reads: [...new Set(reads.filter((t) => !writes.includes(t) || /\bSELECT\b/i.test(q)))], keyword: kw[0], ordered: /\bORDER\s+BY\b/i.test(q) };
};

type EntryCalls = readonly { call: string; kind?: string | undefined }[];
type PackageJson = { name?: string; bin?: string | Record<string, string> };

export function extractCalls(ctx: TsContext, fw: Framework, given: CallEntry[], { isTest, entryCalls = [], packages }: { isTest: (f: string) => boolean | undefined; entryCalls?: EntryCalls | undefined; packages: readonly [string, PackageJson][] }): Calls {
  const { ts, checker, sources, decls, declOfNode, symbolTarget, lineOf, rel, sym, aliased, importOf, text, calleeText, isFn, unwrap, outer, returnedBy, stringOf } = ctx;
  const runtime = (spec: string) => RUNTIME.test(spec) || fw.runtime.test(spec);
  const outside = (b: { client: string; key: string }, text: string): SiteBody & Pick<At, "text"> => ({ via: "external", system: b.client, bind: b.key, store: isStoreName(b.client) || undefined, text });
  const containsFn = (n: any, d = 0): boolean => {
    n = unwrap(n);
    if (!n || d > 6) return false;
    if (isFn(n)) return true;
    if (ts.isYieldExpression(n)) return keepsFn(n);
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) return containsFn(n.expression, d + 1) || (n.arguments ?? []).some((a: ts.Node) => containsFn(a, d + 1));
    if (ts.isPropertyAccessExpression(n)) return containsFn(n.expression, d + 1);
    if (ts.isObjectLiteralExpression(n)) return n.properties.some((p: ts.Node) => (ts.isPropertyAssignment(p) ? containsFn(p.initializer, d + 1) : ts.isMethodDeclaration(p)));
    if (ts.isArrayLiteralExpression(n)) return n.elements.some((e: ts.Node) => containsFn(e, d + 1));
    return false;
  };
  const libraryRoot = (n: ts.Node) => {
    const r = ts.isCallExpression(n) ? rootOf(n.expression) : undefined;
    return r && ts.isIdentifier(r) && importOf(sym(r))?.external ? aliased(sym(r)) : undefined;
  };
  const keepsFn = (y: ts.YieldExpression) => {
    const call = unwrap(y.expression), v = outer(y), lib = call && libraryRoot(call);
    if (!lib || !ts.isVariableDeclaration(v) || !ts.isIdentifier(v.name) || !call.arguments.some((a: ts.Node) => { const f = unwrap(a); return isFn(f) && f.parameters.length > 0; })) return false;
    const held = sym(v.name);
    const handedBack = (n: ts.Node): boolean => (libraryRoot(n) === lib && (n as ts.CallExpression).arguments.some((a) => { const x = unwrap(a); return ts.isIdentifier(x) && sym(x) === held; })) || !!ts.forEachChild(n, (c) => handedBack(c) || undefined);
    return handedBack(v.getSourceFile());
  };
  const rootOf = (e: any): any => { e = unwrap(e); while (e && (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) || ts.isElementAccessExpression(e))) e = unwrap(e.expression); return e; };

  const scopes: Record<string, Scope> = {}, scopeOfNode = new Map<ts.Node, string>(), memberImpls: Record<string, Record<string, (string | { callee: ts.Identifier } | { node: ts.Node })[]>> = {};
  const addScope = (node: any, name: string, parent: string | null, extra: Partial<Scope> = {}) => {
    const sf = node.getSourceFile(), file = rel(sf.fileName), decl = declOfNode.get(node);
    let id = decl ?? (parent ? `${parent}.${name}` : `${file}#${name}`);
    if (!decl && scopes[id]) id += `@${lineOf(sf, node.getStart(sf))}`;
    const init = ts.isVariableDeclaration(node) ? node.initializer : ts.isVariableStatement(node) ? node.declarationList.declarations[0]?.initializer : ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) ? node.initializer : undefined;
    const fn = scopes[id]?.fn || isFn(node) || (init ? containsFn(init) : false) || undefined;
    const span = decl ? decls[decl] : { start: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.getEnd()) };
    scopes[id] = { id, file, name: id.split("#")[1], start: span.start, end: span.end, parent: parent ?? undefined, fn, ...extra };
    scopeOfNode.set(node, id);
    return id;
  };
  const nameOf = (n: any): string | null => (n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isPrivateIdentifier(n)) ? n.text : null);
  type Owner = { kind: "service" | "contract"; id: string };
  const libraryImport = (s: ts.Symbol | undefined) => { const imp = importOf(s); return imp?.external && !runtime(imp.spec) ? imp.spec : null; };
  const libraryCall = (n: ts.Node | undefined): n is ts.CallExpression | ts.NewExpression => {
    if (!n || !(ts.isCallExpression(n) || ts.isNewExpression(n))) return false;
    const r = rootOf(n.expression);
    return !!(r && ts.isIdentifier(r) && libraryImport(sym(r)));
  };
  const contractNamed = (x: ts.Node | undefined) => {
    const d = x && ts.isIdentifier(x) ? aliased(sym(x))?.valueDeclaration : undefined;
    const init = d && ts.isVariableDeclaration(d) ? unwrap(d.initializer) : undefined;
    const id = libraryCall(init) ? declOfNode.get(d!) ?? declOfNode.get(d!.parent.parent) : undefined;
    const library = id && libraryImport(sym(rootOf(init.expression)));
    return id && library && !fw.wired.has(id) ? { key: `${CONTRACT_DISPATCH_PREFIX}${id}`, id, init: init as ts.CallExpression | ts.NewExpression, library } : null;
  };
  const contractArg = (call: ts.CallExpression | ts.NewExpression) => libraryCall(call) ? (call.arguments ?? []).map((a) => contractNamed(rootOf(a))).find(Boolean) ?? null : null;
  const contractOf = (call: ts.CallExpression | ts.NewExpression): Owner | null => { const t = contractArg(call); return t && { kind: "contract", id: t.key }; };
  const heldBy = (call: ts.Node) => { const v = outer(call); return ts.isVariableDeclaration(v) && unwrap(v.initializer) === call; };
  const namesOf = (init: ts.CallExpression | ts.NewExpression) => {
    const own = contractArg(init)?.key, out: (NonNullable<ReturnType<typeof contractNamed>> & { at: ts.Node })[] = [];
    const naming = (x: ts.Node): void => {
      const t = contractNamed(x);
      if (t) { if (t.key !== own) out.push({ ...t, at: x }); }
      else if (!isFn(x)) ts.forEachChild(x, naming);
    };
    (init.arguments ?? []).forEach(naming);
    return out;
  };
  const servedNames = new Map<ts.Node, ReturnType<typeof namesOf>>(), named = new Set<string>();
  for (const [f, sf] of sources) if (!isTest(f)) {
    const scan = (n: ts.Node): void => {
      const served = (ts.isCallExpression(n) || ts.isNewExpression(n)) && heldBy(n) && (n.arguments ?? []).some((a) => containsFn(a)) ? contractArg(n) : null;
      if (served && !servedNames.has(served.init)) { const names = namesOf(served.init); servedNames.set(served.init, names); for (const t of names) named.add(t.key); }
      ts.forEachChild(n, scan);
    };
    scan(sf);
  }
  const servedBy = (call: ts.CallExpression | ts.NewExpression) => { const c = heldBy(call) ? null : contractArg(call); return c && named.has(c.key) ? c : null; };
  const implOf = (obj: ts.ObjectLiteralExpression): Owner | null => {
    const svc = fw.implemented(obj);
    if (svc) return { kind: "service", id: svc };
    const p = outer(obj);
    if (ts.isCallExpression(p)) return contractOf(p);
    const fnCall: ts.Node | undefined = returnedBy(obj)?.parent;
    const call = fnCall && ts.isCallExpression(fnCall) && fw.holdsFn.test(calleeText(fnCall)) ? fnCall.parent : fnCall;
    return call && ts.isCallExpression(call) ? contractOf(call) : null;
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
    const next: { from: string; fn: ts.Node; at: ts.Node; to: string; when: Guard[]; with: string[]; constant?: LineSpan }[] = [];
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
      const besides = (lit: ts.Node): string[] => {
        const out: string[] = [];
        for (let c: ts.Node = lit, up: any = lit.parent; ts.isPropertyAssignment(up) || ts.isObjectLiteralExpression(up) || ts.isParenthesizedExpression(up) || ts.isAsExpression(up) || ts.isSatisfiesExpression(up) || (ts.isConditionalExpression(up) && c !== up.condition); c = up, up = up.parent)
          if (ts.isObjectLiteralExpression(up)) out.push(...up.properties.filter((x: ts.Node) => x !== c).map((x: ts.Node) => x.getText().replace(/\s+/g, " ").slice(0, 80)));
        return out;
      };
      const pick = (lit: ts.Node, at: ts.Node, constant?: ts.Node) => {
        const to = ts.isStringLiteralLike(lit) && handedOn(lit) ? scopeOfKey.get(lit.text) : undefined;
        const span = constant && constant.getSourceFile() === fn.getSourceFile() ? { line: lineOf(constant.getSourceFile(), constant.getStart()), end: lineOf(constant.getSourceFile(), constant.getEnd()) } : undefined;
        if (to && to !== scope && !next.some((x) => x.from === scope && x.to === to && x.at === at)) next.push({ from: scope, fn, at, to, when: guards(at), with: besides(lit), ...(span ? { constant: span } : {}) });
      };
      const literals = (n: ts.Node, at: ts.Node, constant: ts.Node): void => { pick(n, at, constant); ts.forEachChild(n, (c) => literals(c, at, constant)); };
      const find = (n: ts.Node): void => {
        const d = ts.isIdentifier(n) ? sym(n)?.valueDeclaration : undefined;
        if (d && ts.isVariableDeclaration(d) && (d.pos < fn.pos || d.end > fn.end) && d.initializer && !containsFn(d.initializer) && ctx.fileSet.has(rel(d.getSourceFile().fileName))) literals(d.initializer, n, d);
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
  const objectMembers: { obj: ts.ObjectLiteralExpression; prop: ts.ObjectLiteralElementLike }[] = [];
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
    if (ts.isIndexedAccessTypeNode(t)) { const b = typeBinding(t.objectType); return b?.kind === "service" ? b : null; }
    if (ts.isTypeQueryNode(t)) { const r = ts.isQualifiedName(t.exprName) ? t.exprName.left : t.exprName; return ts.isIdentifier(r) ? nameBinding(r) : null; }
    if (ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && SUBSET_TYPE.test(t.typeName.text)) return typeBinding(t.typeArguments?.[0]);
    if (ts.isTypeReferenceNode(t)) {
      const outside = fw.serviceOf(t.typeName);
      if (outside?.kind === "external") return { kind: "client", client: outside.name, key: keyAt(t) };
      const n = ts.isQualifiedName(t.typeName) ? t.typeName.right : t.typeName;
      return nameBinding(n, ts.isQualifiedName(t.typeName) ? t.typeName.left : null);
    }
    return null;
  };
  const nameBinding = (n: any, left?: any): Binding | null => {
    const s = sym(n);
    const svc = symbolTarget(s) ?? undefined, shaped = aliased(s)?.declarations?.map((d) => fw.shapes.get(d)).find(Boolean);
    if (svc && fw.services.has(svc)) return { kind: "service", service: svc };
    if (shaped) return { kind: "service", service: shaped };
    const spec = libraryImport(left && ts.isIdentifier(left) ? sym(left) : s);
    if (spec && CLIENT_TYPE.test(n.text)) return { kind: "client", client: spec, key: `${spec}:${n.text}` };
    return null;
  };
  const parameterType = (call: ts.CallExpression, i: number) => {
    const callee = unwrap(call.expression);
    const s = aliased(sym(ts.isPropertyAccessExpression(callee) ? callee.name : callee));
    const r = !s?.declarations?.length && ts.isPropertyAccessExpression(callee) ? unwrap(callee.expression) : null;
    const b = r && ts.isIdentifier(r) ? bindingOf(r) : null;
    const d = b?.kind === "service" ? fw.services.get(b.service)?.find((m) => nameOf(m.name) === callee.name.text) : s?.declarations?.[0];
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
  const valueScope = (d: ts.Declaration | undefined, parent: string) => {
    if (d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && !scopeOfNode.has(d)) addScope(d, d.name.text, parent, { inline: true });
  };
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    const visit = (n: any, parent: string | null) => {
      let here = parent;
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (!parent || containsFn(n.initializer))) {
        const v = unwrap(n.initializer);
        const holdsFn = isFn(v) || (ts.isCallExpression(v) && !ts.isAwaitExpression(n.initializer) && fw.holdsFn.test(calleeText(v)));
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
        if (svc) byMember(memberImpls, svc, nameOf(n.name)!).push(here!);
        else if (owner) byMember(ifaceImpls, owner.id, nameOf(n.name)!).push(here!);
        else if (!lib) objectMembers.push({ obj: n.parent, prop: n });
      } else if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent) && nameOf(n.name) && parent && implOf(n.parent)?.kind === "service") {
        const members = byMember(memberImpls, implOf(n.parent)!.id, nameOf(n.name)!), v = unwrap(n.initializer);
        if (ts.isIdentifier(v)) { valueScope(aliased(sym(v))?.valueDeclaration, parent); members.push({ callee: v }); }
        else members.push(here = addScope(n, nameOf(n.name)!, parent));
      } else if (ts.isShorthandPropertyAssignment(n) && parent && implOf(n.parent)?.kind === "service") {
        const t = checker.getShorthandAssignmentValueSymbol(n)?.valueDeclaration;
        if (t) { valueScope(t, parent); byMember(memberImpls, implOf(n.parent)!.id, n.name.text).push({ node: t }); }
      } else if ((ts.isShorthandPropertyAssignment(n) || ts.isPropertyAssignment(n)) && ts.isObjectLiteralExpression(n.parent) && nameOf(n.name) && parent) {
        objectMembers.push({ obj: n.parent, prop: n });
      } else if (parent && isFn(n) && (ts.isCallExpression(outer(n)) || ts.isNewExpression(outer(n)))) {
        const call: ts.CallExpression | ts.NewExpression = outer(n), callee = unwrap(call.expression);
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
        const d = aliased(sym(name))?.valueDeclaration, i = call.arguments?.findIndex((a) => unwrap(a) === n) ?? -1;
        const served = servedBy(call);
        if (i >= 0 && ((d && ctx.fileSet.has(rel(d.getSourceFile().fileName))) || served)) {
          const p = parametersOf(d)?.[i]?.name;
          here = addScope(n, `${name.getText()}(${served ? served.id.split("#")[1] : p && ts.isIdentifier(p) ? p.text : i + 1})`, parent, { inline: true });
        }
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

  const boundIn = new Map<string, string>();
  const keyAt = (n: ts.Node) => { const file = rel(n.getSourceFile().fileName), key = `${file}:${lineOf(n.getSourceFile(), n.getStart())}`; boundIn.set(key, file); return key; };
  const yieldedBinding = (y: ts.Node | undefined, at: ts.Node): Binding | null => {
    const r = y && ts.isYieldExpression(y) && y.asteriskToken && y.expression ? fw.serviceOf(unwrap(y.expression)) : null;
    if (!r) return null;
    return r.kind === "external" ? { kind: "client", client: r.name, key: keyAt(at) } : { kind: "service", service: r.id };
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
          else if (rb?.kind === "imported" && !runtime(rb.imported) && (ts.isNewExpression(init) || /create|connect|client|init|open|adapter/i.test(text(init.expression)))) b = { kind: "client", client: rb.imported, key: keyAt(d) };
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
    const d = t?.valueDeclaration;
    const firstFn = (n: ts.Node | undefined) => { let f: ts.Node | undefined; const find = (x: ts.Node) => { if (!f && isFn(x)) f = x; else if (!f) ts.forEachChild(x, find); }; if (n) find(n); return f; };
    const fns = d && ctx.fileSet.has(rel(d.getSourceFile().fileName)) ? [ts.isVariableDeclaration(d) ? firstFn(d.initializer) : d] : call.arguments.map(unwrap).filter(isFn);
    const exprs: ts.Expression[] = [];
    for (const fn of fns) {
      if (!fn || !isFn(fn) || !fn.body) continue;
      if (!ts.isBlock(fn.body)) exprs.push(fn.body);
      const walk = (n: ts.Node) => { if (ts.isReturnStatement(n) && n.expression) exprs.push(n.expression); if (!isFn(n)) ts.forEachChild(n, walk); };
      if (ts.isBlock(fn.body)) ts.forEachChild(fn.body, walk);
    }
    returnDepth++;
    try {
      for (const e of exprs) {
        const r = rootOf(e);
        let x: any = unwrap(e), ns: string | null = null;
        while (x && !ns && (ts.isCallExpression(x) || ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x))) { const l = fw.serviceOf(x); if (l?.kind === "external") ns = l.name; x = unwrap(x.expression); }
        if (ns) return { kind: "client", client: ns, key: `external:${ns}` };
        const b = (ts.isCallExpression(unwrap(e)) ? returnedBinding(unwrap(e)) : null) ?? (r && ts.isIdentifier(r) ? bindingOf(r) : null);
        if (b?.kind === "client" || b?.kind === "service") return b;
      }
    } finally { returnDepth--; }
    return null;
  };
  const paramOf = (d: ts.Declaration | undefined): Param | null => {
    if (!d || !ts.isParameter(d) || !isFn(d.parent)) return null;
    let up: ts.Node = d.parent;
    while (!scopeOfNode.has(up)) {
      const p = outer(up);
      const held = ts.isCallExpression(p) && p.arguments.some((a) => unwrap(a) === up) && fw.holdsFn.test(calleeText(p).replace(/\(.*$/, ""));
      if (!held && !((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && unwrap(p.initializer) === up)) return null;
      up = p;
    }
    return { fn: scopeOfNode.get(up)!, i: (d.parent as ts.SignatureDeclaration).parameters.indexOf(d) };
  };
  const paramMember = (root: ts.Identifier, member: string) => {
    const d = sym(root)?.valueDeclaration, param = paramOf(d);
    return param && { iface: `${root.text} (parameter ${param.i + 1} of ${param.fn.split("#")[1]})`, member, decl: keyAt(d!), dispatch: { kind: "param" as const, param } };
  };
  const declValue = (d: ts.Declaration | undefined): string | Param | null => {
    const t = scopeOfDecl(d);
    return t ? (!fw.wired.has(t) && scopes[t]?.fn ? t : null) : paramOf(d);
  };
  const boundValue = (e: ts.Expression): string | Param | null => {
    let x = unwrap(e);
    if (ts.isYieldExpression(x) && x.expression) x = unwrap(x.expression);
    if (isFn(x)) return scopeOfNode.get(x) ?? null;
    const name = ts.isIdentifier(x) ? x : ts.isPropertyAccessExpression(x) ? x.name : null;
    const s = name && aliased(sym(name));
    return s ? declValue(s.valueDeclaration ?? s.declarations?.[0]) : null;
  };
  const memberValue = (p: ts.ObjectLiteralElementLike) => scopeOfNode.get(p)
    ?? (ts.isPropertyAssignment(p) ? boundValue(p.initializer) : ts.isShorthandPropertyAssignment(p) ? declValue(checker.getShorthandAssignmentValueSymbol(p)?.valueDeclaration) : null);
  const interfaceOf = (nameNode: ts.Node) => {
    const s = sym(nameNode);
    const d = s?.declarations?.[0];
    if (!d || !(ts.isPropertySignature(d) || ts.isMethodSignature(d))) return null;
    const f = rel(d.getSourceFile().fileName);
    if (!ctx.fileSet.has(f)) return null;
    for (const [service, ms] of fw.services) if (ms.includes(d)) return { service };
    let p: any = d.parent;
    while (p && !ts.isInterfaceDeclaration(p) && !ts.isTypeAliasDeclaration(p) && !ts.isClassDeclaration(p) && !ts.isSourceFile(p)) p = p.parent;
    if (!p || ts.isSourceFile(p)) return null;
    const owner = declOfNode.get(p);
    if (owner && fw.services.has(owner)) return { service: owner };
    return p.name ? { iface: p.name.text, key: `${f}#${p.name.text}`, file: f, line: lineOf(d.getSourceFile(), d.getStart()) } : null;
  };
  const scopeTarget = (id: ts.Node): string | null => {
    const sid = declTarget(id);
    return sid && !fw.wired.has(sid) ? sid : null;
  };
  const declTarget = (id: ts.Node): string | null => {
    const t = aliased(sym(id));
    return scopeOfDecl(t?.valueDeclaration ?? t?.declarations?.[0]);
  };
  const scopeOfDecl = (d: ts.Declaration | undefined): string | null => {
    if (!d) return null;
    if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent)) return importedTarget(d);
    return scopeOfNode.get(d) ?? (ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) ? scopeOfNode.get(d.parent.parent) : undefined) ?? null;
  };
  const importedTarget = (d: ts.BindingElement): string | null => {
    const holder = d.parent.parent;
    const then = ts.isParameter(holder) ? outer(holder.parent) : null;
    const from = unwrap(ts.isVariableDeclaration(holder) ? holder.initializer : then && ts.isCallExpression(then) && ts.isPropertyAccessExpression(then.expression) && then.expression.name.text === "then" ? then.expression.expression : null);
    const spec = from && ts.isCallExpression(from) && from.expression.kind === ts.SyntaxKind.ImportKeyword ? from.arguments[0] : undefined;
    const mod = spec && ts.isStringLiteralLike(spec) ? sym(spec) : undefined;
    const name = nameOf(d.propertyName ?? d.name);
    const exported = mod && name ? checker.tryGetMemberInModuleExports(name, mod) : undefined;
    const t = aliased(exported);
    return scopeOfDecl(t?.valueDeclaration ?? t?.declarations?.[0]);
  };

  for (const { obj, prop } of objectMembers) {
    const scope = memberValue(prop), i = typeof scope === "string" && (implOf(obj)?.id ?? ifaceOfObject(obj));
    if (i) byMember(ifaceImpls, i, nameOf(prop.name)!).push(scope);
  }
  const routeOf = (verb: string, url: ts.Node | undefined) => {
    const p = url && stringOf(url, "*");
    return p && /^(\w+:\/\/|\*?\/).*\w/.test(p) ? `${verb === "del" ? "DELETE" : verb.toUpperCase()} ${p}` : undefined;
  };
  const argsTo = new Map<string, ts.Expression[][]>();
  const argumentsTo = ({ fn, i }: Param) => (argsTo.get(fn) ?? []).flatMap((args) => args[i] ?? []);
  const builtRoutes = (e: ts.Node | undefined, seen = new Set<ts.Node>()): string[] => {
    e = unwrap(e);
    if (!e || seen.has(e)) return [];
    seen.add(e);
    if (ts.isIdentifier(e)) {
      const d = aliased(sym(e))?.valueDeclaration, param = paramOf(d);
      return d && ts.isVariableDeclaration(d) ? builtRoutes(d.initializer, seen) : param ? argumentsTo(param).flatMap((a) => builtRoutes(a, seen)) : [];
    }
    if (ts.isPropertyAccessExpression(e)) return builtRoutes(e.expression, seen);
    if (ts.isConditionalExpression(e)) return [...builtRoutes(e.whenTrue, seen), ...builtRoutes(e.whenFalse, seen)];
    if (!ts.isCallExpression(e)) return [];
    const callee = unwrap(e.expression);
    const sent = ts.isPropertyAccessExpression(callee) && HTTP_VERB.test(callee.name.text) ? routeOf(callee.name.text, e.arguments[0]) : undefined;
    if (sent) return [sent];
    const chained = builtRoutes(callee, seen);
    return chained.length ? chained : e.arguments.flatMap((a) => builtRoutes(a, seen));
  };
  const sentRoutes = (call: ts.CallExpression | ts.NewExpression) => [...new Set(ts.isCallExpression(call) ? builtRoutes(call) : (call.arguments ?? []).flatMap((a) => builtRoutes(a)))];
  const fetchRoute = (call: ts.CallExpression | ts.NewExpression) => {
    const init = unwrap(call.arguments?.[1]);
    const method = init && ts.isObjectLiteralExpression(init) ? init.properties.find((p): p is ts.PropertyAssignment | ts.ShorthandPropertyAssignment => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && nameOf(p.name) === "method") : undefined;
    const verb = !method ? "GET" : stringOf(ts.isPropertyAssignment(method) ? method.initializer : method.name, "");
    return verb ? routeOf(verb, call.arguments?.[0]) : undefined;
  };

  const sites: Types.Mutable<Site>[] = [], requests = new Map<Types.Mutable<Site>, { call: ts.CallExpression | ts.NewExpression; callable: boolean }>(), called: CallEntry[] = [], binds: Record<string, Bind[]> = {}, inputs = new Map<Types.Mutable<Site> & { via: "call" | "service" }, Record<string, string>>(), definitions = new Set<string>();
  const exits = (st: ts.Statement): boolean => ts.isReturnStatement(st) || ts.isThrowStatement(st) || (ts.isBlock(st) && !!st.statements.length && exits(st.statements.at(-1)!));
  const testText = (e: ts.Node) => e.getText().replace(/\s+/g, " ").slice(0, 80);
  const condOf = (n: ts.Node, scopeNode: ts.Node): Cond | undefined => {
    for (let c: ts.Node = n, p: any = n.parent; p && p !== scopeNode; c = p, p = p.parent) {
      const sf = p.getSourceFile();
      if (ts.isIfStatement(p) && c !== p.expression) return { kind: c !== p.thenStatement ? "else" : !p.elseStatement && exits(p.thenStatement) ? "guard" : "if", test: testText(p.expression), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isConditionalExpression(p) && c !== p.condition) return { kind: c === p.whenTrue ? "if" : "else", test: testText(p.condition), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isCatchClause(p)) return { kind: "catch", line: lineOf(sf, p.getStart(sf)) };
      if (ts.isCaseClause(p)) return { kind: "case", test: p.expression.getText().slice(0, 80), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isBinaryExpression(p) && c === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) return { kind: p.operatorToken.getText() as "&&" | "||" | "??", test: testText(p.left), line: lineOf(sf, p.getStart(sf)) };
      if (ts.isCallExpression(p) && p.arguments.includes(c as ts.Expression)) {
        const name = ts.isPropertyAccessExpression(p.expression) ? p.expression.name.text : ts.isIdentifier(p.expression) ? p.expression.text : "";
        if (HANDLER.test(name) || fw.handler.test(name)) return { kind: "handler", test: calleeText(p).slice(0, 60), line: lineOf(sf, p.getStart(sf)) };
      }
    }
    const arm = (ts.isPropertyAssignment(scopeNode) || ts.isMethodDeclaration(scopeNode)) && ts.isObjectLiteralExpression(scopeNode.parent) && scopes[scopeOfNode.get(scopeNode)!]?.inline ? scopeNode : null;
    if (arm && (arm.parent as ts.ObjectLiteralExpression).properties.filter((p) => ts.isMethodDeclaration(p) || (ts.isPropertyAssignment(p) && isFn(unwrap(p.initializer)))).length > 1) return { kind: "case", test: nameOf(arm.name)!, line: lineOf(arm.getSourceFile(), arm.getStart()) };
    return undefined;
  };
  const exitsBefore = (n: ts.Node): EarlyExit[] => {
    const out: EarlyExit[] = [];
    for (let c: ts.Node = n, p: any = n.parent; p && !isFn(p); c = p, p = p.parent) {
      if (!ts.isBlock(p) && !ts.isSourceFile(p) && !ts.isCaseOrDefaultClause(p)) continue;
      const sf = p.getSourceFile();
      for (const st of p.statements.filter((st: ts.Statement) => st.end <= c.pos))
        if (ts.isIfStatement(st) && !st.elseStatement && exits(st.thenStatement)) out.push({ test: testText(st.expression), line: lineOf(sf, st.getStart(sf)), end: lineOf(sf, st.getEnd()) });
    }
    return out.sort((a, b) => a.line - b.line);
  };
  const exitDecidedBy = (n: ts.Node): EarlyExit | undefined => {
    for (let c: ts.Node = n, p: any = n.parent; p && !isFn(p); c = p, p = p.parent) {
      if (!ts.isIfStatement(p) || c !== p.expression || p.elseStatement || !exits(p.thenStatement)) continue;
      const sf = p.getSourceFile();
      return { test: testText(p.expression), line: lineOf(sf, p.getStart(sf)), end: lineOf(sf, p.getEnd()) };
    }
    return undefined;
  };
  const passedTo = (n: ts.Node) => {
    for (let c: ts.Node = n, p: any = n.parent; p && !isFn(p); c = p, p = p.parent)
      if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.arguments?.includes(c as ts.Expression)) return { line: lineOf(p.getSourceFile(), p.expression.getStart()), text: p.expression.getText().split("\n")[0].trim().slice(0, 80) };
    return undefined;
  };
  for (const [f, sf] of sources) {
    if (isTest(f)) continue;
    const topLevel = topLevelOf(f);
    const add = (n: ts.Node, scope: string, scopeNode: ts.Node, s: SiteBody & Partial<Pick<At, "text">>) => {
      const line = lineOf(sf, n.getStart(sf));
      const site: Types.Mutable<Site> = { scope, file: f, line, end: lineOf(sf, n.getEnd()), text: n.getText().split("\n")[0].trim().slice(0, 80), ...s, cond: condOf(n, scopeNode) };
      const unless = exitsBefore(n);
      if (unless.length) site.unless = unless;
      const decides = exitDecidedBy(n);
      if (decides) site.decides = decides;
      if (site.via === "call" || site.via === "service" || site.via === "dynamic") { const into = passedTo(n); if (into) site.passedTo = into; }
      sites.push(site);
      const call = outer(n);
      if ((site.via === "call" || site.via === "service") && (ts.isCallExpression(call) || ts.isNewExpression(call)) && call.arguments?.includes(n as ts.Expression))
        inputs.set(site, Object.fromEntries(call.arguments.map(unwrap).filter(ts.isObjectLiteralExpression).flatMap((o: ts.ObjectLiteralExpression) => o.properties.flatMap((x) => ts.isPropertyAssignment(x) && nameOf(x.name) && ts.isStringLiteralLike(x.initializer) ? [[nameOf(x.name)!, x.initializer.text]] : []))));
      return site;
    };
    const define = (at: ts.Node, handedTo: ts.Node, owner: string, scopeNode: ts.Node) => {
      const definition = defined.get(handedTo)!;
      add(at, owner, scopeNode, { via: "define", ...definition });
      definitions.add(owner);
      for (const x of nextOf(definedMembers.get(handedTo)!)) add(x.at, x.from, x.fn, { via: "next", to: x.to, system: definition.system, ...(x.when.length ? { when: x.when } : {}), ...(x.with.length ? { with: x.with } : {}), ...(x.constant ? { constant: x.constant } : {}) });
    };
    const visit = (n: any, scope: string | null, scopeNode: ts.Node) => {
      if (scopeOfNode.has(n)) { scope = scopeOfNode.get(n)!; scopeNode = n; }
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
      const owner = scope ?? topLevel;
      const handedOver: ts.Node[] = ts.isCallExpression(n) || ts.isNewExpression(n) ? (n.arguments ?? []).filter((a: ts.Node) => { const v = unwrap(a); return isFn(v) || ts.isIdentifier(v) || (ts.isCallExpression(v) && fw.holdsFn.test(calleeText(v))); }) : [];
      ts.forEachChild(n, (c: ts.Node) => { if (!handedOver.includes(c)) visit(c, scope, scopeNode); });
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const held = heldBy(n), contract = held ? contractOf(n)?.id : servedBy(n)?.key;
        const handler = held ? scope : (n.arguments ?? []).map((a: ts.Node) => scopeOfNode.get(unwrap(a))).find(Boolean);
        if (contract && handler && Object.keys(ifaceImpls[contract] ?? {}).every((m) => m === FUNCTION_PARAMETER_MEMBER) && (n.arguments ?? []).some((a: ts.Node) => containsFn(a)))
          byMember(ifaceImpls, contract, FUNCTION_PARAMETER_MEMBER).push(handler);
        for (const t of servedNames.get(n) ?? []) add(t.at, owner, scopeNode, { via: "dynamic", iface: `${scopes[t.id].name} (served through ${t.library})`, member: FUNCTION_PARAMETER_MEMBER, decl: `${scopes[t.id].file}:${scopes[t.id].start}`, dispatch: { kind: "iface", key: t.key }, text: t.at.getText() });
        const callee = unwrap(n.expression);
        const named = ts.isCallExpression(n) ? calleeText(n) : "";
        for (const ec of entryCalls) if (named === ec.call || named.endsWith("." + ec.call)) {
          const lit = (n.arguments as ts.NodeArray<ts.Expression>).find(ts.isStringLiteralLike)?.text;
          called.push({ kind: ec.kind ?? "entry", label: `${ec.call}${lit ? ` "${lit}"` : ""}`, file: f, line: lineOf(sf, n.getStart(sf)), end: lineOf(sf, n.getEnd()), unit: owner });
        }
        const definition = defined.get(n);
        if (definition) define(callee, n, owner, scopeNode);
        const tcall = ts.isIdentifier(callee) ? declTarget(callee) : ts.isPropertyAccessExpression(callee) ? declTarget(callee.name) : null;
        const args: Types.DeepMutable<Bind["args"]> = [];
        if (tcall) (n.arguments ?? []).forEach((a: ts.Expression, i: number) => {
          const value = boundValue(a), obj = unwrap(a);
          const members = ts.isObjectLiteralExpression(obj) ? Object.fromEntries(obj.properties.flatMap((p) => { const v = nameOf(p.name) && memberValue(p); return v ? [[nameOf(p.name)!, v]] : []; })) : {};
          args[i] = value ? { [FUNCTION_PARAMETER_MEMBER]: value } : Object.keys(members).length ? members : null;
        });
        if (tcall) (argsTo.get(tcall) ?? argsTo.set(tcall, []).get(tcall)!).push([...(n.arguments ?? [])]);
        if (args.some(Boolean)) (binds[tcall!] ??= []).push({ scope: owner, file: f, line: lineOf(sf, n.getStart(sf)), args });
        if (ts.isIdentifier(callee)) {
          const t = scopeTarget(callee);
          const pm = t ? null : paramMember(callee, FUNCTION_PARAMETER_MEMBER);
          if (t) add(callee, owner, scopeNode, { via: "call", to: t, text: callee.text });
          else if (pm) add(callee, owner, scopeNode, { via: "dynamic", ...pm, text: callee.text });
          else if (callee.text === "fetch" && !sym(callee)?.declarations?.length) { const route = fetchRoute(n); add(n, owner, scopeNode, { via: "external", system: "fetch (HTTP)", ...(route ? { routes: [route] } : {}), text: "fetch(" }); }
        } else if (ts.isPropertyAccessExpression(callee)) {
          const t = scopeTarget(callee.name);
          const iface = t ? null : interfaceOf(callee.name);
          const root = rootOf(callee);
          const b = root && ts.isIdentifier(root) ? bindingOf(root) : yieldedBinding(root, callee);
          const member = root && unwrap(callee.expression) === root ? callee.name.text : null;
          const chain = callee.getText().replace(/\s+/g, "");
          const pm = !t && !iface?.service && !(iface?.key && ifaceImpls[iface.key]?.[callee.name.text]?.length) && !b && member ? paramMember(root, member) : null;
          const made = !t && b?.kind === "made" && member && scopes[`${b.made}.${member}`] ? `${b.made}.${member}` : null;
          const contract = !t && b?.kind === "contract" && member && ifaceImpls[b.contract]?.[member] ? b : null;
          if (t) add(callee, owner, scopeNode, { via: "call", to: t, text: chain });
          else if (contract) {
            const contractId = contract.contract.slice(CONTRACT_DISPATCH_PREFIX.length);
            const contractDecl = scopes[contractId];
            add(callee, owner, scopeNode, { via: "dynamic", iface: `${contractDecl?.name ?? contractId} (served through ${contract.client})`, member: member!, decl: contractDecl ? `${contractDecl.file}:${contractDecl.start}` : "", dispatch: { kind: "iface", key: contract.contract }, text: chain });
          } else if (made) add(callee, owner, scopeNode, { via: "call", to: made, text: chain });
          else if (pm) add(callee, owner, scopeNode, { via: "dynamic", ...pm, text: chain });
          else if (b?.kind === "service" && (member || iface?.service)) add(callee, owner, scopeNode, { via: "service", service: b.service, member: member ?? callee.name.text, text: chain });
          else if (iface?.service) add(callee, owner, scopeNode, { via: "service", service: iface.service, member: callee.name.text, text: chain });
          else if (iface?.key) add(callee, owner, scopeNode, { via: "dynamic", iface: iface.iface, member: callee.name.text, decl: `${iface.file}:${iface.line}`, dispatch: { kind: "iface", key: iface.key }, text: chain });
          else if ((b?.kind === "client" || b?.kind === "contract") && !IN_PROCESS_METHOD.test(callee.name.text)) {
            const handlers = (n.arguments ?? []).flatMap((a: ts.Node) => { const x = rootOf(a); const id = x && ts.isIdentifier(x) ? scopeTarget(x) : null; return id && scopes[id]?.fn ? [id] : []; });
            if (handlers.length) add(callee, owner, scopeNode, { via: "register", system: b.client, bind: b.key, handlers, member: callee.name.text, text: chain });
            else requests.set(add(n, owner, scopeNode, outside(b, chain)), { call: n, callable: true });
          }
        }
      } else if (ts.isObjectLiteralExpression(n) && defined.has(n)) {
        define(n, n, owner, scopeNode);
      } else if (ts.isTaggedTemplateExpression(n)) {
        const r = rootOf(n.tag);
        const b = r && ts.isIdentifier(r) ? bindingOf(r) : null;
        const q = sqlOf(stringOf(n.template, "?"));
        if (q && (b?.kind === "client" || b?.kind === "imported")) add(n, owner, scopeNode, { via: "sql", system: b.kind === "client" ? b.client : b.imported, ...q, text: q.keyword });
      } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && !(ts.isCallExpression(n.parent) && unwrap(n.parent.expression) === n)) {
        const b = bindingOf(n.expression);
        if (b?.kind === "service") add(n, owner, scopeNode, { via: "service", service: b.service, member: n.name.text, text: n.getText() });
        else if (b?.kind === "client" && !IN_PROCESS_METHOD.test(n.name.text) && ts.isCallExpression(n.parent) && n.parent.arguments.includes(n)) {
          requests.set(add(n, owner, scopeNode, outside(b, n.getText())), { call: n.parent, callable: checker.getTypeAtLocation(n).getCallSignatures().length > 0 });
        }
      } else if (ts.isIdentifier(n) && n.parent && !(ts.isCallExpression(n.parent) && n.parent.expression === n) && !(ts.isNewExpression(n.parent) && n.parent.expression === n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !("name" in n.parent && n.parent.name === n) && !ts.isPropertyAssignment(n.parent)) {
        const t = scopeTarget(n);
        if (t && t !== owner) add(n, owner, scopeNode, { via: "call", to: t, ref: true, text: n.text });
      }
      for (const c of handedOver) visit(c, scope, scopeNode);
    };
    visit(sf, null, sf);
  }

  const bins = packages.flatMap(([m, pkg]) => Object.entries(typeof pkg.bin === "string" ? { [String(pkg.name).split("/").pop()!]: pkg.bin } : pkg.bin ?? {}).flatMap(([name, bin]): CallEntry[] => {
    const f = ctx.resolve(m, bin.startsWith(".") ? bin : `./${bin}`);
    const sf = f && !isTest(f) ? sources.find(([x]) => x === f)?.[1] : undefined;
    return f && sf ? [{ kind: "main", label: `${name} (bin)`, file: f, line: 1, end: lineOf(sf, sf.getEnd()), unit: topLevelOf(f) }] : [];
  }));
  const entries = [...given, ...bins, ...called].filter((e, i, all) => all.findIndex((x) => x.file === e.file && x.line === e.line) === i);
  const impls: Record<string, Record<string, string[]>> = {};
  for (const [svc, m] of Object.entries(memberImpls)) for (const [k, v] of Object.entries(m))
    byMember(impls, svc, k).push(...new Set(v.map((x) => (typeof x === "string" ? x : "node" in x ? scopeOfNode.get(x.node) : scopeTarget(x.callee))).filter((x): x is string => !!x)));
  for (const m of Object.values(ifaceImpls)) for (const k of Object.keys(m)) m[k] = [...new Set(m[k])];
  const contractName = (key: string) => scopes[key.slice(CONTRACT_DISPATCH_PREFIX.length)].name;
  for (const [key, members] of Object.entries(ifaceImpls)) if (key.startsWith(CONTRACT_DISPATCH_PREFIX))
    for (const [m, hs] of Object.entries(members)) for (const h of hs)
      entries.push({ kind: "handler", label: m === FUNCTION_PARAMETER_MEMBER ? contractName(key) : `${contractName(key)}.${m}`, file: scopes[h].file, line: scopes[h].start, end: scopes[h].end, unit: h });
  for (const s of sites) if (s.via === "define" && s.name) entries.push({ kind: "handler", label: s.name, file: s.file, line: s.line, end: s.line, unit: s.scope });
  for (const [site, { call }] of requests) { const routes = sentRoutes(call); if (routes.length && site.via === "external") site.routes = routes; }
  const httpClients = new Set(sites.flatMap((s) => s.via === "external" && s.routes && s.bind ? [s.bind] : []));
  for (const s of sites) if (s.via === "external") {
    const host = s.routes?.map((r) => r.match(/^\S+ \w+:\/\/([^/]+)/)?.[1]).find(Boolean), file = s.bind && httpClients.has(s.bind) ? boundIn.get(s.bind) : undefined;
    if (host || file) s.api = host ? { host } : { file: file! };
  }
  for (const s of sites) if (s.via === "external" && (s.routes ? s.routes.every((r) => /^(GET|HEAD) /.test(r)) : LOOKUP_METHOD.test(s.text.split(".").pop()!))) s.lookup = true;
  for (let i = sites.length - 1; i >= 0; i--) {
    const s = sites[i];
    if (s.via === "dynamic" && (s.dispatch.kind === "param" ? !paramTargets(binds, s.dispatch.param, s.member).length : s.dispatch.key.startsWith(CONTRACT_DISPATCH_PREFIX) && !ifaceImpls[s.dispatch.key]?.[s.member]?.length)) sites.splice(i, 1);
    if (s.via === "external" && requests.get(s)?.callable === false && !s.routes) sites.splice(i, 1);
  }
  for (const [site, input] of inputs) if (Object.keys(input).length && callTargets(impls, site).some((t) => definitions.has(t))) site.input = input;
  return { scopes, sites, impls, ifaceImpls, entries, binds };
}

export const withPythonCalls = (calls: Calls | null, py: PythonCalls): Calls => {
  const sites = py.sites.flatMap((s): Site[] => {
    if (s.via !== "sql") return [s];
    const { sql, ...at } = s, q = sqlOf(sql);
    return q ? [{ ...at, ...q, text: q.keyword }] : [];
  });
  if (!calls) return { ...py, impls: {}, binds: {}, sites };
  return { ...calls, scopes: { ...calls.scopes, ...py.scopes }, sites: [...calls.sites, ...sites], ifaceImpls: { ...calls.ifaceImpls, ...py.ifaceImpls }, entries: [...calls.entries, ...py.entries] };
};
