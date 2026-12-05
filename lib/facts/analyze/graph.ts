import path from "node:path";
import * as Effect from "effect/Effect";
import type * as Types from "effect/Types";
import { readText, remove, run, trackedFiles, writeJSON, writeText, fsStatSize, type Atlas } from "../../core/io.ts";
import { AtlasError, ROOT } from "../../core/config.ts";
import { decodeJSON } from "../../core/decode.ts";
import { globRe } from "../../core/text.ts";
import { PythonOutput, type Calls, type FileEdge, type Files, type Graph, type Inventory, type ModuleEdge, type Modules, type Units } from "../schema.ts";
import { analyzeTs } from "./ts.ts";
import { EFFECT_IMPORT, effectUnits } from "./effect.ts";
import { extractCalls, noFramework, withPythonCalls } from "./calls.ts";
import { analyzeGo } from "./go.ts";
import { cycles, layerOrder, lift, pageRank } from "../../core/digraph.ts";
import { importGraph } from "../edges.ts";

export const IMPORT_LANGS = ["typescript", "javascript", "python", "go"];

const LANG: [RegExp, string][] = [
  [/\.(ts|tsx|mts|cts)$/, "typescript"], [/\.(js|jsx|mjs|cjs)$/, "javascript"], [/\.py$/, "python"], [/\.go$/, "go"],
  [/\.rs$/, "rust"], [/\.(java|kt|kts|scala)$/, "jvm"], [/\.(cs|fs)$/, "dotnet"], [/\.(c|h|cc|cpp|cxx|hpp|hh)$/, "c/c++"],
  [/\.rb$/, "ruby"], [/\.php$/, "php"], [/\.swift$/, "swift"], [/\.(ex|exs)$/, "elixir"], [/\.sol$/, "solidity"],
  [/\.(sh|bash)$/, "shell"], [/\.(sql)$/, "sql"], [/\.(proto)$/, "proto"], [/\.(vue|svelte)$/, "javascript"],
];
const DEFAULT_EXCLUDE = [
  /(^|\/)(node_modules|vendor|third_party|dist|build|out|target|\.next|coverage|__pycache__)\//,
  /\.min\.(js|css)$/, /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock)$/,
];
const TEST_DIR = /(^|\/)(tests?|__tests__|spec|specs|testdata|fixtures?|e2e)\//;
const TEST_NAME = /\.(test|spec|stories|story)(?=\.[a-z]+$)|_test(?=\.(go|py)$)/;
const TEST_SUPPORT = /(^|\/)(conftest\.py|testing\.[a-z]+|tests?[-_][^/]*\.[a-z]+)$/;
const TEST_RUNNER = /^(vitest|@effect\/vitest|jest|@jest\/globals|mocha|ava|node:test|bun:test|@playwright\/test|pytest|unittest|testing)(\/|\.|$)/;
const isTest = (f: string) => TEST_DIR.test(f) || TEST_NAME.test(f) || TEST_SUPPORT.test(f);
const MANIFESTS = /(^|\/)(package\.json|pyproject\.toml|setup\.py|setup\.cfg|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|[^/]+\.csproj|mix\.exs|Gemfile|composer\.json|deno\.json)$/;
const RULE_FILES = /(^|\/)(\.importlinter|importlinter\.ini|\.dependency-cruiser\.[cm]?js(on)?|tach\.toml|nx\.json|project\.json|\.depguard\.ya?ml|deny\.toml|archunit\.properties|CODEOWNERS|\.github\/CODEOWNERS|AGENTS\.md|CLAUDE\.md|ARCHITECTURE\.md|CONTRIBUTING\.md|\.cursor\/rules\/[^/]+|\.github\/copilot-instructions\.md|docs\/adr\/[^/]+|docs\/decisions\/[^/]+)$/i;
const CI_FILES = /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|Jenkinsfile|azure-pipelines\.yml|\.buildkite\/.*)$/;
const DEPLOY_FILES = /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|fly\.toml|Procfile|app\.yaml|vercel\.json|netlify\.toml|render\.yaml|[^/]+\.tf|Chart\.yaml|values[^/]*\.yaml|kustomization\.yaml|k8s\/[^/]+\.ya?ml|serverless\.ya?ml|nginx[^/]*\.conf)$/;
const ENTRY_NAMES = /(^|\/)(main|index|cli|server|app|__main__|manage|wsgi|asgi|cmd)\.[a-z]+$|(^|\/)cmd\/[^/]+\/main\.go$|(^|\/)bin\/[^/]+$/;

export const changeSubjects = (files: Files) => {
  const name = (f: string) => f.slice(f.lastIndexOf("/") + 1);
  const sources = Object.keys(files).filter((f) => !files[f].test);
  const byName = new Map<string, string[]>();
  for (const f of sources) byName.set(name(f), [...(byName.get(name(f)) ?? []), f]);
  const subjects = new Map(sources.map((f) => [f, f]));
  for (const t of Object.keys(files).filter((f) => files[f].test)) {
    const stripped = t.replace(TEST_DIR, "$1").replace(TEST_NAME, "");
    const same = byName.get(name(stripped)) ?? [];
    const subject = files[stripped]?.test === false ? stripped : same.length === 1 ? same[0] : undefined;
    if (subject) subjects.set(t, subject);
  }
  return subjects;
};

export const analyzeGraph = (atlas: Atlas) => Effect.gen(function* () {
  const { target, git, config } = atlas;
  const exclude = [...DEFAULT_EXCLUDE, ...(config.scope?.exclude ?? []).map((g) => globRe(g))];
  const all = yield* trackedFiles(git);
  const inScope = all.filter((f) => !exclude.some((r) => r.test(f)));
  const head = (yield* git("rev-parse", "HEAD")).trim();
  const sources = new Map<string, string>();
  const source = (f: string) => sources.has(f) ? Effect.succeed(sources.get(f)!) : Effect.tap(readText(path.join(target, f)), (t) => Effect.sync(() => sources.set(f, t)));

  const manifests = inScope.filter((f) => MANIFESTS.test(f));
  const roots = [...new Set(manifests.map((m) => path.posix.dirname(m)))].sort((a, b) => b.length - a.length);
  const pkgOf = (f: string) => roots.find((r) => r === "." || f.startsWith(r + "/")) ?? ".";
  const moduleOf = (f: string) => {
    const r = pkgOf(f);
    let rel = r === "." ? f : f.slice(r.length + 1);
    let prefix = r === "." ? "" : r + "/";
    const m = rel.match(/^(src|lib|internal|pkg|app)\//);
    if (m && rel.split("/").length > 2) { prefix += m[1] + "/"; rel = rel.slice(m[0].length); }
    const seg = rel.split("/");
    return seg.length > 1 ? prefix + seg[0] : (prefix ? prefix.replace(/\/$/, "") : "(root)");
  };

  const files: Types.DeepMutable<Files> = {};
  const importsTestRunner = (fs: string[]) => { for (const f of fs) if (files[f].imports.some((i) => i.external && TEST_RUNNER.test(i.spec))) files[f].test = true; };
  const include = (config.scope?.include ?? []).map((g) => globRe(g));
  for (const f of inScope) {
    if (/^\.(?!github\/)[^/]+\//.test(f) && !include.some((r) => r.test(f))) continue;
    const lang = LANG.find(([re]) => re.test(f))?.[1];
    if (!lang) continue;
    const size = yield* fsStatSize(path.join(target, f));
    if (size === null || size > 1_000_000) continue;
    const src = yield* source(f);
    files[f] = { lang, loc: src.split("\n").length, test: isTest(f), package: pkgOf(f), module: moduleOf(f), defs: [], imports: [] };
  }
  const adapters: Types.Mutable<Inventory["adapters"]> = {};
  const packageJsons: [string, any][] = [];
  for (const m of manifests.filter((m) => m.endsWith("package.json"))) {
    const text = yield* source(m);
    try { packageJsons.push([m, JSON.parse(text)]); } catch {}
  }

  const jsFiles = Object.keys(files).filter((f) => files[f].lang === "typescript" || files[f].lang === "javascript");
  let tsGraph: ReturnType<typeof analyzeTs> | null = null, units: Units | null = null, calls: Calls | null = null;
  if (jsFiles.length) {
    tsGraph = analyzeTs({ target, files, jsFiles, tracked: inScope, packageDirs: new Map(packageJsons.flatMap(([m, pkg]) => (pkg.name ? [[pkg.name, path.posix.dirname(m)]] : []))) });
    adapters.typescript = { files: jsFiles.length, parseErrors: tsGraph.parseErrors, tsconfigs: tsGraph.tsconfigs, declarations: Object.keys(tsGraph.decls).length, references: tsGraph.refs.length };
    importsTestRunner(jsFiles);
    const testFile = (f: string) => files[f]?.test;
    const effect = jsFiles.some((f) => files[f].imports.some((i) => i.external && EFFECT_IMPORT.test(i.spec))) ? effectUnits(tsGraph.ctx, { isTest: testFile }) : null;
    if (effect) {
      units = { framework: "effect", ...effect.units };
      adapters.effect = { services: units.services.length, layers: units.layers.length, externals: units.externals.length, entries: effect.entries.length };
    }
    calls = extractCalls(tsGraph.ctx, effect?.framework ?? noFramework, effect?.entries ?? [], { isTest: testFile, entryCalls: config.units?.entryCalls, packages: packageJsons });
  }

  const pyFiles = Object.keys(files).filter((f) => files[f].lang === "python");
  if (pyFiles.length) {
    const listing = atlas.facts(".py-files.json");
    yield* writeJSON(listing, { files: pyFiles, tests: pyFiles.filter((f) => files[f].test), testRunner: TEST_RUNNER.source, manifests: manifests.filter((m) => /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg)$/.test(m)) });
    const r = yield* run("python3", ["-I", path.join(ROOT, "lib/facts/analyze/python.py"), target, listing]);
    yield* remove(listing);
    if (r.code === 0) {
      const { value: py, problems } = decodeJSON(PythonOutput, r.stdout);
      if (!py) return yield* new AtlasError({ message: `lib/facts/analyze/python.py printed facts that don't match their schema: ${problems.join("; ")}` });
      for (const f of py.tests) files[f].test = true;
      let parseErrors = 0;
      for (const [f, v] of Object.entries(py.files)) {
        files[f].defs = [...v.defs]; files[f].imports = v.imports.map(({ names, ...i }) => (names ? { ...i, names: [...names] } : i));
        if (v.parseError) { files[f].parseError = v.parseError; parseErrors++; }
      }
      adapters.python = { files: pyFiles.length, parseErrors };
      calls = withPythonCalls(calls, py.calls);
    } else adapters.python = { files: pyFiles.length, error: (r.stderr || "python3 failed").slice(0, 300) };
  }

  const go = yield* analyzeGo(files, manifests, source);
  if (go) adapters.go = go;
  importsTestRunner(Object.keys(files).filter((f) => files[f].lang === "go"));

  const edges: Record<string, { from: string; to: string; weight: number; names: Set<string>; typeOnly: boolean; line: number }> = {};
  const inbound: Record<string, number> = {};
  for (const [f, r] of Object.entries(files)) {
    for (const i of r.imports) {
      if (!i.file || i.file === f) continue;
      const k = `${f}\t${i.file}`;
      const e = (edges[k] ??= { from: f, to: i.file, weight: 0, names: new Set(), typeOnly: true, line: i.line });
      if (!i.typeOnly) e.typeOnly = false;
      e.weight += i.weight ?? Math.max(1, (i.names ?? []).length);
      for (const n of i.names ?? []) e.names.add(n);
      if (!r.test) inbound[i.file] = (inbound[i.file] ?? 0) + 1;
    }
  }
  const edgeList: FileEdge[] = Object.values(edges).map((e) => ({ ...e, weight: +e.weight.toFixed(2), names: [...e.names].slice(0, 12), typeOnly: e.typeOnly || undefined }));
  for (const [f, r] of Object.entries(files)) r.inbound = inbound[f] ?? 0;

  const modules: Types.DeepMutable<Modules> = {};
  for (const r of Object.values(files)) {
    const m = (modules[r.module] ??= { package: r.package, files: 0, testFiles: 0, loc: 0, langs: {}, inbound: 0, outbound: 0 });
    if (r.test) m.testFiles++;
    else { m.files++; m.loc += r.loc; m.langs[r.lang] = (m.langs[r.lang] ?? 0) + 1; }
  }
  const modEdges: Record<string, Types.Mutable<ModuleEdge>> = {};
  for (const e of edgeList) {
    if (files[e.from].test) continue;
    const a = files[e.from].module, b = files[e.to].module;
    if (a === b) continue;
    const k = `${a} -> ${b}`;
    const me = (modEdges[k] ??= { from: a, to: b, imports: 0, example: `${e.from} -> ${e.to}` });
    me.imports++;
    modules[a].outbound++; modules[b].inbound++;
  }
  const runtime = importGraph(files, edgeList, { types: false });
  const moduleGraph = lift(runtime, (f) => files[f].module);
  const order = layerOrder(Object.keys(modules), moduleGraph, (m) => [0, m]);

  const nodes = Object.keys(files).filter((f) => !files[f].test);
  const idx = Object.fromEntries(nodes.map((f, i) => [f, i]));
  const out: [number, number][][] = nodes.map(() => []);
  for (const e of edgeList) if (e.from in idx && e.to in idx) out[idx[e.from]].push([idx[e.to], Math.sqrt(e.weight)]);
  const rank = pageRank(out, nodes.map(() => 1 / nodes.length), { damping: 0.85, iterations: 60 });
  nodes.forEach((f, i) => (files[f].rank = +(rank[i] * nodes.length).toFixed(3)));

  const uses: Record<string, Record<string, number>> = {};
  for (const e of edgeList) if (!files[e.from].test) for (const n of e.names) (uses[e.to] ??= {})[n] = (uses[e.to][n] ?? 0) + 1;
  const ranked = [...nodes].sort((a, b) => files[b].rank! - files[a].rank!);
  const budget = config.repoMapChars ?? 16000;
  let map = `# Repo map (central files by PageRank over the import graph, with their most-used definitions)\n\n`;
  for (const f of ranked) {
    const r = files[f];
    const u = uses[f] ?? {};
    const defs = [...r.defs].sort((a, b) => (u[b.name] ?? 0) - (u[a.name] ?? 0) || a.start - b.start).slice(0, 8);
    const lines = (yield* source(f)).split("\n");
    const block = `${f}  (rank ${r.rank}, ${r.loc} lines, imported by ${r.inbound})\n` + defs.map((d) => `  L${d.start}: ${lines[d.start - 1]?.trim().slice(0, 140)}${u[d.name] ? `   [used by ${u[d.name]}]` : ""}`).join("\n") + "\n";
    if (map.length + block.length > budget) break;
    map += block;
  }

  const langs: Record<string, { files: number; testFiles: number; loc: number }> = {};
  for (const r of Object.values(files)) { const l = (langs[r.lang] ??= { files: 0, testFiles: 0, loc: 0 }); r.test ? l.testFiles++ : (l.files++, (l.loc += r.loc)); }
  const pkgScripts: Record<string, Record<string, unknown>> = {};
  for (const [m, pkg] of packageJsons) if (pkg.scripts) pkgScripts[m] = pkg.scripts;
  const inventory: Inventory = {
    head, files: all.length, inScope: inScope.length, analysedFiles: Object.keys(files).length, langs, adapters,
    manifests, packageScripts: pkgScripts,
    ruleFiles: inScope.filter((f) => RULE_FILES.test(f)),
    ci: inScope.filter((f) => CI_FILES.test(f)),
    deploy: inScope.filter((f) => DEPLOY_FILES.test(f)),
    docs: inScope.filter((f) => /\.(md|mdx|rst|adoc)$/i.test(f) && !/(^|\/)(CHANGELOG|LICENSE)/i.test(f) && f.split("/").length <= 3).slice(0, 80),
    entryCandidates: nodes.filter((f) => ENTRY_NAMES.test(f)).slice(0, 60),
    unimported: nodes.filter((f) => !files[f].inbound && IMPORT_LANGS.includes(files[f].lang)).sort((a, b) => files[b].loc - files[a].loc).slice(0, 40),
    moduleCycles: cycles(moduleGraph),
    fileCycles: cycles(runtime).length,
  };

  yield* writeJSON(atlas.facts("files.json"), files);
  yield* writeJSON(atlas.facts("edges.json"), edgeList);
  yield* writeJSON(atlas.facts("graph.json"), { head, decls: tsGraph?.decls ?? {}, refs: tsGraph?.refs ?? [], packageRefs: tsGraph?.packageRefs ?? [] } satisfies Graph);
  yield* (calls ? writeJSON(atlas.facts("calls.json"), calls) : remove(atlas.facts("calls.json")));
  yield* (units ? writeJSON(atlas.facts("units.json"), units) : remove(atlas.facts("units.json")));
  yield* writeJSON(atlas.facts("modules.json"), modules);
  yield* writeJSON(atlas.facts("module-edges.json"), Object.values(modEdges).sort((a, b) => b.imports - a.imports) satisfies ModuleEdge[]);
  yield* writeJSON(atlas.facts("inventory.json"), inventory);
  yield* writeText(atlas.facts("module-order.txt"), order.join("\n") + "\n");
  yield* writeText(atlas.facts("repo-map.md"), map);
  yield* writeText(atlas.facts("head.txt"), head + "\n");
  return { files, inScope, edges: edgeList, modules: Object.keys(modules).length, adapters };
});
