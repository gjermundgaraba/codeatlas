// Deterministic skeleton: inventory, symbols, resolved import graph, modules, topological order, repo map.
// Language adapters: JS/TS (Babel), Python (stdlib ast), Go (go.mod + import blocks). Other languages
// get files, sizes and git signals but no import edges; say so in the summary instead of guessing.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, trackedFiles, writeJSON } from "../util.mjs";

const require = createRequire(import.meta.url);
const { parse } = require("@babel/parser");

const LANG = [
  [/\.(ts|tsx|mts|cts)$/, "typescript"], [/\.(js|jsx|mjs|cjs)$/, "javascript"], [/\.py$/, "python"], [/\.go$/, "go"],
  [/\.rs$/, "rust"], [/\.(java|kt|kts|scala)$/, "jvm"], [/\.(cs|fs)$/, "dotnet"], [/\.(c|h|cc|cpp|cxx|hpp|hh)$/, "c/c++"],
  [/\.rb$/, "ruby"], [/\.php$/, "php"], [/\.swift$/, "swift"], [/\.(ex|exs)$/, "elixir"], [/\.sol$/, "solidity"],
  [/\.(sh|bash)$/, "shell"], [/\.(sql)$/, "sql"], [/\.(proto)$/, "proto"], [/\.(vue|svelte)$/, "javascript"],
];
const DEFAULT_EXCLUDE = [
  /(^|\/)(node_modules|vendor|third_party|dist|build|out|target|\.next|coverage|__pycache__)\//,
  /\.min\.(js|css)$/, /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock)$/,
];
export const TEST_RE = /(^|\/)(tests?|__tests__|spec|specs|testdata|fixtures?|e2e)\/|\.(test|spec|stories|story)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|(^|\/)conftest\.py$/;
const MANIFESTS = /(^|\/)(package\.json|pyproject\.toml|setup\.py|setup\.cfg|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|[^/]+\.csproj|mix\.exs|Gemfile|composer\.json|deno\.json)$/;
const RULE_FILES = /(^|\/)(\.importlinter|importlinter\.ini|\.dependency-cruiser\.[cm]?js(on)?|tach\.toml|nx\.json|project\.json|\.depguard\.ya?ml|deny\.toml|archunit\.properties|CODEOWNERS|\.github\/CODEOWNERS|AGENTS\.md|CLAUDE\.md|ARCHITECTURE\.md|CONTRIBUTING\.md|\.cursor\/rules\/[^/]+|\.github\/copilot-instructions\.md|docs\/adr\/[^/]+|docs\/decisions\/[^/]+)$/i;
const CI_FILES = /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|Jenkinsfile|azure-pipelines\.yml|\.buildkite\/.*)$/;
const DEPLOY_FILES = /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|fly\.toml|Procfile|app\.yaml|vercel\.json|netlify\.toml|render\.yaml|[^/]+\.tf|Chart\.yaml|values[^/]*\.yaml|kustomization\.yaml|k8s\/[^/]+\.ya?ml|serverless\.ya?ml|nginx[^/]*\.conf)$/;
const ENTRY_NAMES = /(^|\/)(main|index|cli|server|app|__main__|manage|wsgi|asgi|cmd)\.[a-z]+$|(^|\/)cmd\/[^/]+\/main\.go$|(^|\/)bin\/[^/]+$/;

export function analyzeGraph(atlas) {
  const { target, git, config } = atlas;
  const exclude = [...DEFAULT_EXCLUDE, ...(config.scope?.exclude ?? []).map((r) => new RegExp(r))];
  const all = trackedFiles(git);
  const inScope = all.filter((f) => !exclude.some((r) => r.test(f)));
  const head = git("rev-parse", "HEAD").trim();

  // Package roots: directories holding a manifest. A file's package is the deepest root above it.
  const manifests = inScope.filter((f) => MANIFESTS.test(f));
  const roots = [...new Set(manifests.map((m) => path.posix.dirname(m)))].sort((a, b) => b.length - a.length);
  const pkgOf = (f) => roots.find((r) => r === "." || f.startsWith(r + "/")) ?? ".";
  const moduleOf = (f) => {
    const r = pkgOf(f);
    let rel = r === "." ? f : f.slice(r.length + 1);
    let prefix = r === "." ? "" : r + "/";
    const m = rel.match(/^(src|lib|internal|pkg|app)\//);
    if (m && rel.split("/").length > 2) { prefix += m[1] + "/"; rel = rel.slice(m[0].length); }
    const seg = rel.split("/");
    return seg.length > 1 ? prefix + seg[0] : (prefix ? prefix.replace(/\/$/, "") : "(root)");
  };

  const files = {};
  // Code in dot-directories (.agents/skills, .amp/plugins, .claude, .vscode) is tooling, not the product;
  // it stays in the inventory (rule files, CI) but is not analysed as code unless scope.include names it.
  const include = (config.scope?.include ?? []).map((r) => new RegExp(r));
  for (const f of inScope) {
    if (/^\.(?!github\/)[^/]+\//.test(f) && !include.some((r) => r.test(f))) continue;
    const lang = LANG.find(([re]) => re.test(f))?.[1];
    if (!lang) continue;
    let size = 0;
    try { size = fs.statSync(path.join(target, f)).size; } catch { continue; }
    if (size > 1_000_000) continue;
    const src = fs.readFileSync(path.join(target, f), "utf8");
    files[f] = { lang, loc: src.split("\n").length, test: TEST_RE.test(f), package: pkgOf(f), module: moduleOf(f), defs: [], imports: [] };
  }
  const fileSet = new Set(Object.keys(files));
  const adapters = {};

  // --- JS / TS ---------------------------------------------------------------------------------
  const jsFiles = Object.keys(files).filter((f) => files[f].lang === "typescript" || files[f].lang === "javascript");
  if (jsFiles.length) {
    const pkgDirs = {};
    for (const m of manifests.filter((m) => m.endsWith("package.json"))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(target, m), "utf8"));
        if (j.name) pkgDirs[j.name] = { dir: path.posix.dirname(m), main: j.main || j.module || j.types };
      } catch {}
    }
    const names = Object.keys(pkgDirs).sort((a, b) => b.length - a.length);
    const exts = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"];
    const tryBase = (base) => {
      base = path.posix.normalize(base);
      for (const c of [base.replace(/\.(m|c)?js$/, ".$1ts"), base.replace(/\.jsx$/, ".tsx")]) if (fileSet.has(c)) return c;
      for (const e of exts) if (fileSet.has(base + e)) return base + e;
      return null;
    };
    const resolve = (from, spec) => {
      if (spec.startsWith(".")) return tryBase(path.posix.join(path.posix.dirname(from), spec)) ?? `UNRESOLVED:${spec}`;
      const name = names.find((n) => spec === n || spec.startsWith(n + "/"));
      if (!name) return null;
      const { dir, main } = pkgDirs[name];
      const sub = spec.slice(name.length).replace(/^\//, "");
      const d = dir === "." ? "" : dir + "/";
      const cands = sub ? [`${d}src/${sub}`, `${d}${sub}`] : [main && `${d}${main.replace(/^\.\//, "").replace(/^dist\//, "src/")}`, `${d}src/index`, `${d}index`].filter(Boolean);
      for (const c of cands) { const r = tryBase(c); if (r) return r; }
      return `UNRESOLVED:${spec}`;
    };
    let parseErrors = 0;
    for (const f of jsFiles) {
      const src = fs.readFileSync(path.join(target, f), "utf8");
      const rec = files[f];
      let ast;
      try {
        const ts = /\.(ts|tsx|mts|cts)$/.test(f);
        ast = parse(src, { sourceType: "unambiguous", errorRecovery: true, plugins: [...(ts ? ["typescript"] : ["flow"]), ...(/x$|\.js$/.test(f) ? ["jsx"] : []), "decorators-legacy", "importAttributes"] });
      } catch (e) {
        rec.parseError = String(e.message).slice(0, 200);
        parseErrors++;
        continue;
      }
      const addImport = (spec, nm) => {
        const r = resolve(f, spec);
        rec.imports.push(r ? { spec, file: r.startsWith("UNRESOLVED") ? undefined : r, unresolved: r.startsWith("UNRESOLVED") || undefined, names: nm } : { spec, external: true });
      };
      for (const n of ast.program.body) {
        if (n.type === "ImportDeclaration" || ((n.type === "ExportNamedDeclaration" || n.type === "ExportAllDeclaration") && n.source)) {
          addImport(n.source.value, (n.specifiers ?? []).map((s) => s.imported?.name ?? s.imported?.value ?? s.local?.name ?? "*"));
        }
        const decl = n.type === "ExportNamedDeclaration" || n.type === "ExportDefaultDeclaration" ? n.declaration : n;
        const exported = n.type.startsWith("Export");
        if (!decl || !decl.type) continue;
        const kind = decl.type.replace(/Declaration$/, "");
        if (decl.declarations) for (const x of decl.declarations) { if (x.id?.name) rec.defs.push({ name: x.id.name, kind, start: n.loc.start.line, end: n.loc.end.line, exported }); }
        else if (decl.id?.name) rec.defs.push({ name: decl.id.name, kind, start: n.loc.start.line, end: n.loc.end.line, exported });
        else if (n.type === "ExportDefaultDeclaration") rec.defs.push({ name: "default", kind, start: n.loc.start.line, end: n.loc.end.line, exported });
      }
      // Dynamic import() and require() anywhere in the file.
      for (const m of src.matchAll(/\b(?:import|require)\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) addImport(m[1], ["*"]);
    }
    adapters.javascript = { files: jsFiles.length, parseErrors };
  }

  // --- Python ----------------------------------------------------------------------------------
  const pyFiles = Object.keys(files).filter((f) => files[f].lang === "python");
  if (pyFiles.length) {
    const listing = atlas.facts(".py-files.txt");
    fs.mkdirSync(path.dirname(listing), { recursive: true });
    fs.writeFileSync(listing, pyFiles.join("\n"));
    const r = spawnSync("python3", ["-I", path.join(ROOT, "lib/analyze/python_graph.py"), target, listing], { encoding: "utf8", maxBuffer: 1 << 30 });
    fs.rmSync(listing);
    if (r.status === 0) {
      const res = JSON.parse(r.stdout);
      let parseErrors = 0;
      for (const [f, v] of Object.entries(res)) {
        files[f].defs = v.defs; files[f].imports = v.imports;
        if (v.parseError) { files[f].parseError = v.parseError; parseErrors++; }
      }
      adapters.python = { files: pyFiles.length, parseErrors };
    } else adapters.python = { files: pyFiles.length, error: (r.stderr || "python3 failed").slice(0, 300) };
  }

  // --- Go --------------------------------------------------------------------------------------
  const goFiles = Object.keys(files).filter((f) => files[f].lang === "go");
  if (goFiles.length) {
    const mods = manifests.filter((m) => m.endsWith("go.mod")).map((m) => {
      const mod = fs.readFileSync(path.join(target, m), "utf8").match(/^module\s+(\S+)/m)?.[1];
      return { dir: path.posix.dirname(m), mod };
    }).filter((m) => m.mod).sort((a, b) => b.mod.length - a.mod.length);
    const byDir = {};
    for (const f of goFiles) (byDir[path.posix.dirname(f)] ??= []).push(f);
    for (const f of goFiles) {
      const src = fs.readFileSync(path.join(target, f), "utf8");
      const block = [...src.matchAll(/^import\s*\(([\s\S]*?)\)|^import\s+(?:\w+\s+)?"([^"]+)"/gm)];
      const specs = block.flatMap((m) => (m[2] ? [m[2]] : [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1])));
      for (const spec of specs) {
        const m = mods.find((m) => spec === m.mod || spec.startsWith(m.mod + "/"));
        if (!m) { files[f].imports.push({ spec, external: true }); continue; }
        const dir = path.posix.join(m.dir, spec.slice(m.mod.length).replace(/^\//, "")).replace(/^\.\//, "");
        const targets = (byDir[dir === "" ? "." : dir] ?? []).filter((t) => !files[t].test);
        if (!targets.length) files[f].imports.push({ spec, unresolved: true });
        for (const t of targets) files[f].imports.push({ spec, file: t, names: ["*"], weight: 1 / targets.length });
      }
      for (const m of src.matchAll(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)|^type\s+([A-Za-z_]\w*)/gm)) {
        const name = m[1] ?? m[2];
        const line = src.slice(0, m.index).split("\n").length;
        files[f].defs.push({ name, kind: m[1] ? "func" : "type", start: line, end: line, exported: /^[A-Z]/.test(name) });
      }
    }
    adapters.go = { files: goFiles.length, modules: mods.map((m) => m.mod) };
  }

  // --- Edges, modules, order -------------------------------------------------------------------
  const edges = {};
  const inbound = {};
  for (const [f, r] of Object.entries(files)) {
    for (const i of r.imports) {
      if (!i.file || i.file === f) continue;
      const k = `${f}\t${i.file}`;
      const e = (edges[k] ??= { from: f, to: i.file, weight: 0, names: new Set() });
      e.weight += i.weight ?? Math.max(1, (i.names ?? []).length);
      for (const n of i.names ?? []) e.names.add(n);
      if (!r.test) inbound[i.file] = (inbound[i.file] ?? 0) + 1;
    }
  }
  const edgeList = Object.values(edges).map((e) => ({ ...e, weight: +e.weight.toFixed(2), names: [...e.names].slice(0, 12) }));
  for (const [f, r] of Object.entries(files)) r.inbound = inbound[f] ?? 0;

  const modules = {};
  for (const [f, r] of Object.entries(files)) {
    const m = (modules[r.module] ??= { package: r.package, files: 0, testFiles: 0, loc: 0, langs: {}, inbound: 0, outbound: 0 });
    if (r.test) m.testFiles++;
    else { m.files++; m.loc += r.loc; m.langs[r.lang] = (m.langs[r.lang] ?? 0) + 1; }
  }
  const modEdges = {};
  for (const e of edgeList) {
    if (files[e.from].test) continue;
    const a = files[e.from].module, b = files[e.to].module;
    if (a === b) continue;
    const k = `${a} -> ${b}`;
    const me = (modEdges[k] ??= { from: a, to: b, imports: 0, example: `${e.from} -> ${e.to}` });
    me.imports++;
    modules[a].outbound++; modules[b].inbound++;
  }
  const deps = {};
  for (const e of Object.values(modEdges)) (deps[e.from] ??= new Set()).add(e.to);
  const order = [], seen = new Set(), stack = new Set(), cycles = [];
  const visit = (m) => {
    if (seen.has(m)) return;
    if (stack.has(m)) { cycles.push(m); return; }
    stack.add(m);
    for (const d of [...(deps[m] ?? [])].sort()) visit(d);
    stack.delete(m); seen.add(m); order.push(m);
  };
  Object.keys(modules).sort().forEach(visit);

  // --- Repo map: personalized PageRank (uniform seed) over the file graph -----------------------
  const nodes = Object.keys(files).filter((f) => !files[f].test);
  const idx = Object.fromEntries(nodes.map((f, i) => [f, i]));
  const out = nodes.map(() => []);
  for (const e of edgeList) if (e.from in idx && e.to in idx) out[idx[e.from]].push([idx[e.to], Math.sqrt(e.weight)]);
  let rank = nodes.map(() => 1 / nodes.length);
  for (let it = 0; it < 60; it++) {
    const next = nodes.map(() => 0.15 / nodes.length);
    let dangling = 0;
    out.forEach((outs, i) => {
      const tot = outs.reduce((s, [, w]) => s + w, 0);
      if (!tot) { dangling += rank[i]; return; }
      for (const [j, w] of outs) next[j] += 0.85 * rank[i] * (w / tot);
    });
    rank = next.map((v) => v + (0.85 * dangling) / nodes.length);
  }
  nodes.forEach((f, i) => (files[f].rank = +(rank[i] * nodes.length).toFixed(3)));

  // Symbol uses: how many non-test files import each exported name.
  const uses = {};
  for (const e of edgeList) if (!files[e.from].test) for (const n of e.names) (uses[e.to] ??= {})[n] = (uses[e.to][n] ?? 0) + 1;
  const ranked = [...nodes].sort((a, b) => files[b].rank - files[a].rank);
  const budget = config.repoMapChars ?? 16000;
  let map = `# Repo map (central files by PageRank over the import graph, with their most-used definitions)\n\n`;
  for (const f of ranked) {
    const r = files[f];
    const u = uses[f] ?? {};
    const defs = [...r.defs].sort((a, b) => (u[b.name] ?? 0) - (u[a.name] ?? 0) || a.start - b.start).slice(0, 8);
    const lines = fs.readFileSync(path.join(target, f), "utf8").split("\n");
    const block = `${f}  (rank ${r.rank}, ${r.loc} lines, imported by ${r.inbound})\n` + defs.map((d) => `  L${d.start}: ${lines[d.start - 1]?.trim().slice(0, 140)}${u[d.name] ? `   [used by ${u[d.name]}]` : ""}`).join("\n") + "\n";
    if (map.length + block.length > budget) break;
    map += block;
  }

  // --- Inventory -------------------------------------------------------------------------------
  const langs = {};
  for (const r of Object.values(files)) { const l = (langs[r.lang] ??= { files: 0, testFiles: 0, loc: 0 }); r.test ? l.testFiles++ : (l.files++, (l.loc += r.loc)); }
  const pkgScripts = {};
  for (const m of manifests.filter((m) => m.endsWith("package.json"))) {
    try { const j = JSON.parse(fs.readFileSync(path.join(target, m), "utf8")); if (j.scripts) pkgScripts[m] = j.scripts; } catch {}
  }
  const inventory = {
    head, files: all.length, inScope: inScope.length, analysedFiles: Object.keys(files).length, langs, adapters,
    manifests, packageScripts: pkgScripts,
    ruleFiles: inScope.filter((f) => RULE_FILES.test(f)),
    ci: inScope.filter((f) => CI_FILES.test(f)),
    deploy: inScope.filter((f) => DEPLOY_FILES.test(f)),
    docs: inScope.filter((f) => /\.(md|mdx|rst|adoc)$/i.test(f) && !/(^|\/)(CHANGELOG|LICENSE)/i.test(f) && f.split("/").length <= 3).slice(0, 80),
    entryCandidates: nodes.filter((f) => ENTRY_NAMES.test(f)).slice(0, 60),
    // Potpie's heuristic: non-test files nothing imports are entry points, scripts, or dead code.
    unimported: nodes.filter((f) => !files[f].inbound && (files[f].lang === "typescript" || files[f].lang === "javascript" || files[f].lang === "python" || files[f].lang === "go")).sort((a, b) => files[b].loc - files[a].loc).slice(0, 40),
    moduleCycles: [...new Set(cycles)],
  };

  writeJSON(atlas.facts("files.json"), files);
  writeJSON(atlas.facts("edges.json"), edgeList);
  writeJSON(atlas.facts("modules.json"), modules);
  writeJSON(atlas.facts("module-edges.json"), Object.values(modEdges).sort((a, b) => b.imports - a.imports));
  writeJSON(atlas.facts("inventory.json"), inventory);
  fs.writeFileSync(atlas.facts("module-order.txt"), order.join("\n") + "\n");
  fs.writeFileSync(atlas.facts("repo-map.md"), map);
  fs.writeFileSync(atlas.facts("head.txt"), head + "\n");
  return { files: Object.keys(files).length, edges: edgeList.length, modules: Object.keys(modules).length, adapters };
}
