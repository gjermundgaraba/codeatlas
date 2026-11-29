// JS/TS adapter on the TypeScript compiler API (typescript 6.x, the last release with the full JS API).
//
// Module resolution: each file is resolved with the options of its nearest tsconfig (paths, baseUrl,
// moduleResolution), then by workspace package name (package.json "name" -> its src/ or main), so a
// monorepo resolves without node_modules installed. Anything else is external.
//
// Output, per file: top-level definitions and resolved imports (with typeOnly), and for the whole
// repository a declaration-level reference graph: which top-level declaration uses which, as a value
// or only as a type, with aliases and re-exports followed to the real declaration.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { Decl, Files, Ref } from "../facts.ts";

export type TsContext = ReturnType<typeof analyzeTs>["ctx"];

const EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const EXT_ENUM: Record<string, ts.Extension> = { ".ts": ts.Extension.Ts, ".tsx": ts.Extension.Tsx, ".mts": ts.Extension.Mts, ".cts": ts.Extension.Cts, ".js": ts.Extension.Js, ".jsx": ts.Extension.Jsx, ".mjs": ts.Extension.Mjs, ".cjs": ts.Extension.Cjs };
const KIND: Partial<Record<ts.SyntaxKind, string>> = {
  [ts.SyntaxKind.FunctionDeclaration]: "Function", [ts.SyntaxKind.ClassDeclaration]: "Class", [ts.SyntaxKind.InterfaceDeclaration]: "Interface",
  [ts.SyntaxKind.TypeAliasDeclaration]: "TypeAlias", [ts.SyntaxKind.EnumDeclaration]: "Enum", [ts.SyntaxKind.ModuleDeclaration]: "Namespace",
};

// The file a package's "exports" names for its root: "./src/x.ts", {".": …}, or {import|default|types: …}.

export function analyzeTs({ target, files, jsFiles, tracked, manifests }: { target: string; files: Files; jsFiles: string[]; tracked: string[]; manifests: string[] }) {
  const abs = (f: string) => path.join(target, f);
  const rel = (p: string) => path.relative(target, p).split(path.sep).join("/");
  const fileSet = new Set(Object.keys(files));

  // --- Resolution --------------------------------------------------------------------------------
  const base: ts.CompilerOptions = { allowJs: true, noEmit: true, noLib: true, types: [], skipLibCheck: true, jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext, allowImportingTsExtensions: true };
  const tsconfigs = tracked.filter((f) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(f) && !/node_modules/.test(f)).filter((f) => /(^|\/)[tj]sconfig\.json$/.test(f));
  const configOpts: Record<string, ts.CompilerOptions> = {};
  for (const c of tsconfigs) {
    const read = ts.readConfigFile(abs(c), ts.sys.readFile);
    if (read.error) continue;
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(abs(c)));
    const o = parsed.options;
    configOpts[path.posix.dirname(c)] = { ...base, ...(o.paths ? { paths: o.paths, pathsBasePath: o.pathsBasePath } : {}), ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}), ...(o.rootDirs ? { rootDirs: o.rootDirs } : {}) };
  }
  const dirs = Object.keys(configOpts).sort((a, b) => b.length - a.length);
  const optsFor = (f: string) => configOpts[dirs.find((d) => d === "." || f.startsWith(d + "/")) ?? ""] ?? base;

  const pkgDirs: Record<string, { dir: string; main: string | undefined; exports: unknown }> = {};
  for (const m of manifests.filter((m) => m.endsWith("package.json"))) {
    try { const j = JSON.parse(fs.readFileSync(abs(m), "utf8")); if (j.name) pkgDirs[j.name] = { dir: path.posix.dirname(m), main: j.main || j.module || j.types || exportOf(j.exports, "."), exports: j.exports }; } catch {}
  }
  const names = Object.keys(pkgDirs).sort((a, b) => b.length - a.length);
  // package.json "exports": a string, or {".": …, "./sub": …} with conditions such as import, default, types.
  function exportOf(ex: any, key: string): string | undefined {
    let v = typeof ex === "string" ? (key === "." ? ex : undefined) : ex?.[key];
    while (v && typeof v === "object") v = v.import ?? v.default ?? v.types ?? v.node ?? Object.values(v)[0];
    return typeof v === "string" ? v : undefined;
  }
  const tryBase = (b: string) => {
    b = path.posix.normalize(b);
    for (const c of [b, b.replace(/\.(m|c)?js$/, ".$1ts"), b.replace(/\.jsx$/, ".tsx")]) if (fileSet.has(c)) return c;
    for (const e of [...EXTS, ...EXTS.map((x) => "/index" + x)]) if (fileSet.has(b + e)) return b + e;
    return null;
  };
  const workspace = (spec: string) => {
    const name = names.find((n) => spec === n || spec.startsWith(n + "/"));
    if (!name) return null;
    const { dir, main, exports } = pkgDirs[name]!;
    const sub = spec.slice(name.length).replace(/^\//, "");
    const d = dir === "." ? "" : dir + "/";
    const subExport = sub && exportOf(exports, `./${sub}`);
    const cands = sub ? [subExport && `${d}${subExport.replace(/^\.\//, "")}`, `${d}src/${sub}`, `${d}${sub}`].filter((x): x is string => !!x) : [main && `${d}${main.replace(/^\.\//, "").replace(/^dist\//, "src/").replace(/\.d\.ts$/, ".ts")}`, `${d}src/index`, `${d}index`].filter((x): x is string => !!x);
    for (const c of cands) { const r = tryBase(c); if (r) return r; }
    return "UNRESOLVED";
  };
  const cache = new Map<string, string | null>();
  // Returns a repo-relative file, "UNRESOLVED" for a repo-looking spec that matched nothing, or null (external).
  const resolve = (from: string, spec: string): string | null => {
    const k = from + "\0" + spec;
    if (cache.has(k)) return cache.get(k)!;
    let r: string | null = null;
    const res = ts.resolveModuleName(spec, abs(from), optsFor(from), ts.sys).resolvedModule;
    if (res && !res.isExternalLibraryImport) {
      const f = rel(res.resolvedFileName);
      if (fileSet.has(f)) r = f;
      else if (f.endsWith(".d.ts")) r = tryBase(f.replace(/\.d\.ts$/, ""));
    }
    if (!r) r = spec.startsWith(".") ? tryBase(path.posix.join(path.posix.dirname(from), spec)) ?? "UNRESOLVED" : workspace(spec);
    cache.set(k, r);
    return r;
  };

  // --- Program -----------------------------------------------------------------------------------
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
  const declOfNode = new Map<ts.Node, string>(); // top-level declaration node -> decl id
  const sources: [string, ts.SourceFile][] = [];

  for (const f of jsFiles) {
    const sf = program.getSourceFile(abs(f));
    const rec = files[f]!;
    if (!sf) { rec.parseError = "not loaded by the TypeScript program"; continue; }
    const diags: ts.Diagnostic[] | undefined = (sf as any).parseDiagnostics;
    if (diags?.length) rec.parseError = ts.flattenDiagnosticMessageText(diags[0]!.messageText, " ").slice(0, 200);
    sources.push([f, sf]);
    const addDef = (name: string, kind: string, node: ts.Node, exported: boolean) => {
      const id = `${f}#${name}`;
      const d = { name, kind, start: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.getEnd()), exported };
      rec.defs.push(d);
      decls[id] = { file: f, ...d };
      declOfNode.set(node, id);
    };
    const addImport = (spec: string, nm: string[], typeOnly: boolean, node: ts.Node) => {
      const r = resolve(f, spec), line = lineOf(sf, node.getStart(sf));
      rec.imports.push(r ? { spec, file: r === "UNRESOLVED" ? undefined : r, unresolved: r === "UNRESOLVED" || undefined, names: nm, typeOnly: typeOnly || undefined, line } : { spec, external: true, typeOnly: typeOnly || undefined, line });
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
    // Dynamic import() and require() anywhere in the file.
    const walk = (n: ts.Node) => {
      if (ts.isCallExpression(n) && n.arguments.length && ts.isStringLiteralLike(n.arguments[0]!) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) addImport((n.arguments[0] as ts.StringLiteralLike).text, ["*"], false, n);
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }

  // --- Declaration-level references ----------------------------------------------------------------
  // Map a symbol to the top-level declaration that owns it, following import aliases and re-exports.
  const topOf = (node: ts.Node): string | null => {
    let n: ts.Node = node;
    while (n && n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
    if (!n) return null;
    if (declOfNode.has(n)) return declOfNode.get(n)!;
    if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) if (declOfNode.has(d) && (node === d || isInside(node, d))) return declOfNode.get(d)!;
    return null;
  };
  const isInside = (node: ts.Node, outer: ts.Node) => node.pos >= outer.pos && node.end <= outer.end;
  const symbolTarget = (sym: ts.Symbol | undefined) => {
    if (!sym) return null;
    if (sym.flags & ts.SymbolFlags.Alias) { try { sym = checker.getAliasedSymbol(sym); } catch { return null; } }
    const d = sym.valueDeclaration ?? sym.declarations?.[0];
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
  const refs = new Map<string, Ref>();
  for (const [f, sf] of sources) {
    const topLevelId = `${f}#(top-level)`;
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) || ts.isImportEqualsDeclaration(stmt) || (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier)) continue;
      const visit = (n: ts.Node, owner: string | null) => {
        if (declOfNode.has(n)) owner = declOfNode.get(n)!;
        if (ts.isIdentifier(n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(n.parent && "name" in n.parent && (n.parent as ts.NamedDeclaration).name === n && declOfNode.has(n.parent))) {
          const to = symbolTarget(checker.getSymbolAtLocation(n));
          const from = owner ?? topLevelId;
          if (to && to !== from) {
            const kind: Ref["kind"] = inTypePosition(n) ? "type" : "value";
            const k = `${from}\t${to}\t${kind}`;
            const r = refs.get(k) ?? { from, to, kind, count: 0, line: lineOf(sf, n.getStart(sf)) };
            r.count++;
            refs.set(k, r);
            if (from === topLevelId && !decls[topLevelId]) decls[topLevelId] = { file: f, name: "(top-level)", kind: "Statements", start: lineOf(sf, stmt.getStart(sf)), end: lineOf(sf, sf.getEnd()), exported: false };
          }
        }
        ts.forEachChild(n, (c) => visit(c, owner));
      };
      visit(stmt, declOfNode.get(stmt) ?? null);
    }
  }
  const ctx = { ts, checker, sources, decls, declOfNode, topOf, symbolTarget, lineOf, rel, fileSet, resolve };
  return { ctx, decls, refs: [...refs.values()], parseErrors: jsFiles.filter((f) => files[f]!.parseError).length, tsconfigs: tsconfigs.length };
}
