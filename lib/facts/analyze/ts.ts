// This adapter uses the TypeScript 6 compiler's JavaScript API, which the TypeScript 7 native compiler does not provide.
import path from "node:path";
import ts from "typescript";
import type * as Types from "effect/Types";
import type { Decl, Files, PackageRef, Ref } from "../schema.ts";

export type TsContext = ReturnType<typeof analyzeTs>["ctx"];

const EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const EXT_ENUM: Record<string, ts.Extension> = { ".ts": ts.Extension.Ts, ".tsx": ts.Extension.Tsx, ".mts": ts.Extension.Mts, ".cts": ts.Extension.Cts, ".js": ts.Extension.Js, ".jsx": ts.Extension.Jsx, ".mjs": ts.Extension.Mjs, ".cjs": ts.Extension.Cjs };
const KIND: Partial<Record<ts.SyntaxKind, string>> = {
  [ts.SyntaxKind.FunctionDeclaration]: "Function", [ts.SyntaxKind.ClassDeclaration]: "Class", [ts.SyntaxKind.InterfaceDeclaration]: "Interface",
  [ts.SyntaxKind.TypeAliasDeclaration]: "TypeAlias", [ts.SyntaxKind.EnumDeclaration]: "Enum", [ts.SyntaxKind.ModuleDeclaration]: "Namespace",
};


export function analyzeTs({ target, files, jsFiles, tracked, packageDirs }: { target: string; files: Types.DeepMutable<Files>; jsFiles: string[]; tracked: string[]; packageDirs: ReadonlyMap<string, string> }) {
  const abs = (f: string) => path.join(target, f);
  const rel = (p: string) => path.relative(target, p).split(path.sep).join("/");
  const fileSet = new Set(Object.keys(files));

  const base: ts.CompilerOptions = { allowJs: true, noEmit: true, noLib: true, types: [], skipLibCheck: true, jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext, allowImportingTsExtensions: true };
  const tsconfigs = tracked.filter((f) => /(^|\/)[tj]sconfig\.json$/.test(f));
  const configOpts: Record<string, ts.CompilerOptions> = {};
  for (const c of tsconfigs) {
    const read = ts.readConfigFile(abs(c), ts.sys.readFile);
    if (read.error) continue;
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(abs(c)));
    const o = parsed.options;
    configOpts[path.posix.dirname(c)] = { ...base, paths: o.paths, pathsBasePath: o.pathsBasePath, baseUrl: o.baseUrl, rootDirs: o.rootDirs, customConditions: o.customConditions };
  }
  const dirs = Object.keys(configOpts).sort((a, b) => b.length - a.length);
  const optsFor = (f: string) => configOpts[dirs.find((d) => d === "." || f.startsWith(d + "/")) ?? ""] ?? base;

  const tryBase = (b: string) => {
    b = path.posix.normalize(b);
    for (const c of [b, b.replace(/\.(m|c)?js$/, ".$1ts"), b.replace(/\.jsx$/, ".tsx")]) if (fileSet.has(c)) return c;
    for (const e of [...EXTS, ...EXTS.map((x) => "/index" + x)]) if (fileSet.has(b + e)) return b + e;
    return null;
  };
  const packageOf = (spec: string) => spec.match(/^(@[^/]+\/)?[^/]+/)?.[0] ?? "";
  const rootLinks = [...packageDirs.keys()].map((name) => abs(path.posix.join("node_modules", name)));
  const inPackage = (p: string): [string, string] | null => {
    const inModules = p.match(/\/node_modules\/(?!.*\/node_modules\/)(.*)$/)?.[1];
    if (inModules !== undefined) { const name = packageOf(inModules), dir = packageDirs.get(name); return dir === undefined ? null : [dir, inModules.slice(name.length)]; }
    const f = rel(p);
    for (const dir of packageDirs.values()) {
      const inPkg = dir === "." ? "/" + f : f.slice(dir.length);
      if ((dir === "." || f.startsWith(dir + "/")) && /^\/dist(\/|$)/.test(inPkg)) return [dir, inPkg];
    }
    return null;
  };
  const linked = (p: string) => {
    const at = inPackage(p);
    if (!at) return p;
    const [dir, inPkg] = at;
    const sources = (/^\/dist(\/|$)/.test(inPkg) ? ["/src", ""].map((s) => inPkg.replace(/^\/dist/, s)) : [inPkg]).map((s) => path.posix.join(dir, s));
    for (const f of sources) {
      const stem = f.match(/^(.*?)(\.d)?\.[mc]?[jt]sx?$/)?.[1];
      const found = stem ? EXTS.map((e) => stem + e).find((c) => fileSet.has(c)) : ts.sys.directoryExists(abs(f)) && f;
      if (found) return abs(found);
    }
    return abs(sources[0]);
  };
  const workspaceHost: ts.ModuleResolutionHost = {
    fileExists: (p) => ts.sys.fileExists(linked(p)),
    readFile: (p) => ts.sys.readFile(linked(p)),
    directoryExists: (p) => rootLinks.some((link) => link.startsWith(p + "/")) || ts.sys.directoryExists(linked(p)),
    realpath: linked,
  };
  const cache = new Map<string, string | null>();
  const resolve = (from: string, spec: string): string | null => {
    const k = from + "\0" + spec;
    if (cache.has(k)) return cache.get(k)!;
    let r: string | null = null;
    const res = ts.resolveModuleName(spec, abs(from), optsFor(from), workspaceHost).resolvedModule;
    const found = res && rel(linked(res.resolvedFileName));
    if (found && fileSet.has(found)) r = found;
    if (!r) r = spec.startsWith(".") ? tryBase(path.posix.join(path.posix.dirname(from), spec)) ?? "UNRESOLVED" : packageDirs.has(packageOf(spec)) ? "UNRESOLVED" : null;
    cache.set(k, r);
    return r;
  };

  const host = ts.createCompilerHost(base, true);
  host.resolveModuleNameLiterals = (lits, containing) => lits.map((lit) => {
    const r = resolve(rel(containing), lit.text);
    return { resolvedModule: r && r !== "UNRESOLVED" ? { resolvedFileName: abs(r), extension: EXT_ENUM[path.extname(r)] ?? ts.Extension.Ts, isExternalLibraryImport: false } : undefined };
  });
  const program = ts.createProgram({ rootNames: jsFiles.map(abs), options: base, host });
  const checker = program.getTypeChecker();

  const lineOf = (sf: ts.SourceFile, pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const isExported = (n: ts.Node) => !!(ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export);
  const decls: Record<string, Decl> = {};
  const declOfNode = new Map<ts.Node, string>();
  const sources: [string, ts.SourceFile][] = [];

  for (const f of jsFiles) {
    const sf = program.getSourceFile(abs(f));
    const rec = files[f];
    if (!sf) { rec.parseError = "not loaded by the TypeScript program"; continue; }
    const diags: ts.Diagnostic[] | undefined = (sf as any).parseDiagnostics;
    if (diags?.length) rec.parseError = ts.flattenDiagnosticMessageText(diags[0].messageText, " ").slice(0, 200);
    sources.push([f, sf]);
    const addDef = (name: string, kind: string, node: ts.Node, exported: boolean) => {
      const id = `${f}#${name}`;
      const d = { name, kind, start: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.getEnd()), exported };
      rec.defs.push(d);
      const same = decls[id];
      decls[id] = same ? { ...same, start: Math.min(same.start, d.start), end: Math.max(same.end, d.end), exported: same.exported || exported } : { file: f, ...d };
      declOfNode.set(node, id);
    };
    const addImport = (spec: string, nm: string[], typeOnly: boolean, node: ts.Node) => {
      const r = resolve(f, spec), line = lineOf(sf, node.getStart(sf));
      rec.imports.push(r ? { spec, file: r === "UNRESOLVED" ? undefined : r, unresolved: r === "UNRESOLVED" || undefined, names: nm, typeOnly: typeOnly || undefined, line } : { spec, external: true, names: nm, typeOnly: typeOnly || undefined, line });
    };
    for (const n of sf.statements) {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
        const c = n.importClause;
        const nm: string[] = [], els: readonly ts.ImportSpecifier[] = c?.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements : [];
        if (c?.name) nm.push("default");
        if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings)) nm.push("*");
        for (const e of els) nm.push((e.propertyName ?? e.name).text);
        addImport(n.moduleSpecifier.text, nm.length ? nm : ["*"], !!c && (c.isTypeOnly || (!c.name && els.length > 0 && els.every((e) => e.isTypeOnly))), n);
      } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
        const els = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements : [];
        addImport(n.moduleSpecifier.text, els.length ? els.map((e) => (e.propertyName ?? e.name).text) : ["*"], n.isTypeOnly || (els.length > 0 && els.every((e) => e.isTypeOnly)), n);
      } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) {
        addImport(n.moduleReference.expression.text, ["*"], n.isTypeOnly, n);
      }
      if (ts.isVariableStatement(n)) {
        for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) addDef(d.name.text, "Variable", n.declarationList.declarations.length === 1 ? n : d, isExported(n));
      } else if (KIND[n.kind] && "name" in n && n.name) addDef((n.name as ts.Identifier).text, KIND[n.kind]!, n, isExported(n));
      else if (ts.isExportAssignment(n)) addDef("default", "Export", n, true);
    }
    const walk = (n: ts.Node) => {
      if (ts.isCallExpression(n) && n.arguments.length && ts.isStringLiteralLike(n.arguments[0]) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) addImport((n.arguments[0] as ts.StringLiteralLike).text, ["*"], false, n);
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }

  const topNode = (node: ts.Node) => { let n = node; while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent; return n; };
  const topOf = (node: ts.Node): string | null => {
    const n = topNode(node);
    if (declOfNode.has(n)) return declOfNode.get(n)!;
    if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) if (declOfNode.has(d) && (node === d || isInside(node, d))) return declOfNode.get(d)!;
    return null;
  };
  const isInside = (node: ts.Node, outer: ts.Node) => node.pos >= outer.pos && node.end <= outer.end;
  const sym = (n: ts.Node) => checker.getSymbolAtLocation(n);
  const importOf = (s: ts.Symbol | undefined) => {
    let d: ts.Node | undefined = s?.declarations?.[0];
    while (d && !ts.isImportDeclaration(d) && !ts.isSourceFile(d)) d = d.parent;
    if (!d || !ts.isImportDeclaration(d) || !ts.isStringLiteral(d.moduleSpecifier)) return null;
    const spec = d.moduleSpecifier.text;
    return { spec, external: resolve(rel(d.getSourceFile().fileName), spec) === null, name: importedName(s) };
  };
  const aliased = (s: ts.Symbol | undefined) => (s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
  const symbolTarget = (s: ts.Symbol | undefined) => {
    const t = aliased(s);
    const d = t?.valueDeclaration ?? t?.declarations?.[0];
    if (!d) return null;
    const f = rel(d.getSourceFile().fileName);
    if (!fileSet.has(f)) return null;
    return topOf(d);
  };
  const inTypePosition = (id: ts.Node) => {
    for (let p: ts.Node = id.parent; p && !ts.isSourceFile(p); p = p.parent) {
      if (ts.isExpressionWithTypeArguments(p)) {
        const h = p.parent;
        return !(ts.isHeritageClause(h) && h.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(h.parent));
      }
      if (ts.isTypeNode(p) || ts.isTypeQueryNode(p)) return true;
      if (ts.isStatement(p) || ts.isExpressionStatement(p) || ts.isBlock(p)) return false;
    }
    return false;
  };
  const importedName = (s: ts.Symbol | undefined) => {
    const d = s?.declarations?.[0];
    return !d ? null : ts.isImportSpecifier(d) ? (d.propertyName ?? d.name).text : ts.isImportClause(d) ? "default" : ts.isNamespaceImport(d) ? "*" : null;
  };
  const isMemberOfValue = (n: ts.Identifier) => ts.isPropertyAccessExpression(n.parent) && n.parent.name === n && !((aliased(sym(n.parent.expression))?.flags ?? 0) & ts.SymbolFlags.Module);
  const memberNamedBy = (n: ts.Identifier) => ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n ? n.parent.name.text : ts.isQualifiedName(n.parent) && n.parent.left === n ? n.parent.right.text : null;
  const refs = new Map<string, Types.DeepMutable<Ref>>(), packageRefs = new Map<string, Types.DeepMutable<PackageRef>>();
  for (const [f, sf] of sources) {
    const topLevelId = `${f}#(top-level)`;
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) || ts.isImportEqualsDeclaration(stmt) || (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier)) continue;
      const visit = (n: ts.Node, owner: string | null) => {
        if (declOfNode.has(n)) owner = declOfNode.get(n)!;
        if (ts.isIdentifier(n) && !isMemberOfValue(n) && !(n.parent && "name" in n.parent && (n.parent as ts.NamedDeclaration).name === n && declOfNode.has(n.parent))) {
          const s = checker.getSymbolAtLocation(n), to = symbolTarget(s);
          const from = owner ?? topLevelId;
          const pkg = to ? null : importOf(s), member = memberNamedBy(n);
          const name = pkg?.external && pkg.name && (!member ? pkg.name : pkg.name === "*" ? member : `${pkg.name}.${member}`);
          const use = <R extends { count: number; lines: number[] }>(store: Map<string, R>, k: string, make: () => R) => {
            const r = store.get(k) ?? make();
            const line = lineOf(sf, n.getStart(sf));
            r.count++;
            if (!r.lines.includes(line)) r.lines.push(line);
            store.set(k, r);
            if (from === topLevelId && !decls[topLevelId]) decls[topLevelId] = { file: f, name: "(top-level)", kind: "Statements", start: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, sf.getEnd()), exported: false };
          };
          const kind: Ref["kind"] = inTypePosition(n) ? "type" : "value";
          if (to && to !== from) use(refs, `${from}\t${to}\t${kind}`, () => ({ from, to, kind, count: 0, lines: [] }));
          else if (pkg && name) use(packageRefs, `${from}\t${pkg.spec}#${name}\t${kind}`, () => ({ from, package: pkg.spec, name, kind, count: 0, lines: [] }));
        }
        ts.forEachChild(n, (c) => visit(c, owner));
      };
      visit(stmt, declOfNode.get(stmt) ?? null);
    }
  }
  const text = (n: ts.Node) => n.getText().replace(/\s+/g, "");
  const calleeText = (call: ts.CallExpression) => text(call.expression).replace(/<.*>$/, "");
  const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isConstructorDeclaration(n);
  const unwrap = (n: any): any => { while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) || ts.isSatisfiesExpression(n))) n = n.expression; return n; };
  const outer = (n: ts.Node) => { let p: any = n.parent; while (p && (ts.isParenthesizedExpression(p) || ts.isSatisfiesExpression(p) || ts.isAsExpression(p))) p = p.parent; return p; };
  const returnedBy = (obj: ts.Node): ts.FunctionLikeDeclaration | null => {
    const p = outer(obj);
    let fn: any = ts.isReturnStatement(p) ? p.parent : ts.isArrowFunction(p) && unwrap(p.body) === obj ? p : null;
    while (fn && !isFn(fn)) fn = fn.parent;
    return fn;
  };
  const stringOf = (n: ts.Node, unknown: string): string => {
    const e = unwrap(n);
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTaggedTemplateExpression(e)) return stringOf(e.template, unknown);
    if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((span) => stringOf(span.expression, unknown) + span.literal.text).join("");
    const d = ts.isIdentifier(e) ? aliased(sym(e))?.valueDeclaration : undefined;
    return d && ts.isVariableDeclaration(d) && d.initializer ? stringOf(d.initializer, unknown) : unknown;
  };
  const ctx = { ts, checker, sources, decls, declOfNode, topNode, topOf, symbolTarget, lineOf, rel, fileSet, resolve, sym, aliased, importOf, text, calleeText, isFn, unwrap, outer, returnedBy, stringOf };
  return { ctx, decls, refs: [...refs.values()], packageRefs: [...packageRefs.values()], parseErrors: jsFiles.filter((f) => files[f].parseError).length, tsconfigs: tsconfigs.length };
}
