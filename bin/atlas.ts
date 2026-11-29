#!/usr/bin/env node
// atlas: deterministic facts + grounded content + a static site, for one target repository.
import fs from "node:fs";
import path from "node:path";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import { AtlasError, ROOT } from "../lib/util.ts";
import { exists, have, listFiles, loadAtlas, makeDirectory, readJSON, readText, run, writeJSON, writeText, type Atlas } from "../lib/io.ts";
import { analyzeGraph } from "../lib/analyze/graph.ts";
import { writeSummary } from "../lib/analyze/summary.ts";
import { generateModel } from "../lib/analyze/model.ts";
import { check, type CheckResult } from "../lib/check.ts";
import { refresh } from "../lib/refresh.ts";
import { buildSite } from "../lib/site.ts";
import { query } from "../lib/query.ts";
import { QUESTIONS } from "../lib/query-core.ts";
import { loadRuleFacts, runRules, type RuleSection } from "../lib/rules.ts";
import { exportModel, reflexionText, writeReflexion } from "../lib/reflexion.ts";
import { flow, writeFlow } from "../lib/flow.ts";
import { diff, diffText } from "../lib/diff.ts";
import { standalonePage } from "../lib/diff-site.ts";

const BRIEFS = path.join(ROOT, "skills", "codebase-atlas", "briefs");
const opt = <A>(f: Flag.Flag<A>) => f.pipe(Flag.optional, Flag.map(Option.getOrUndefined));
const bool = (name: string) => Flag.Boolean(name).pipe(Flag.withDefault(false));
const AtlasDir = GlobalFlag.Setting("atlas")({ flag: opt(Flag.String("atlas").pipe(Flag.withFallbackConfig(Config.String("ATLAS_DIR")), Flag.withDescription("the atlas directory (default: $ATLAS_DIR, else cwd or its parents)"))) });
const withAtlas = <A, E, R>(f: (atlas: Atlas) => Effect.Effect<A, E, R>) => AtlasDir.pipe(Effect.orDie, Effect.flatMap(loadAtlas), Effect.flatMap(f));
const described = (text: string) => Command.withDescription(text);

const init = Command.make("init", {
  target: Argument.String("target-repo"),
  out: opt(Flag.String("out")), name: opt(Flag.String("name")), repoUrl: opt(Flag.String("repo-url")),
}, (c) => Effect.gen(function* () {
    const target = path.resolve(c.target);
    if (!(yield* exists(path.join(target, ".git")))) return yield* new AtlasError({ message: `${target} is not a git checkout` });
    const out = path.resolve(c.out ?? path.join(process.cwd(), "atlas-" + path.basename(target)));
    if (yield* exists(path.join(out, "atlas.json"))) return yield* new AtlasError({ message: `${out}/atlas.json exists` });
    let repoUrl = c.repoUrl;
    if (!repoUrl) {
      const u = (yield* run("git", ["-C", target, "remote", "get-url", "origin"])).stdout.trim();
      const m = u.match(/github\.com[:/](.+?)(\.git)?$/);
      repoUrl = m ? `https://github.com/${m[1]}` : "";
    }
    for (const d of ["facts", "content/pages", "content/walkthroughs", "content/model", "content/audits", "content/views", "content/agent-files", "content/evals", "work"]) yield* makeDirectory(path.join(out, d));
    yield* writeJSON(path.join(out, "atlas.json"), { name: c.name ?? path.basename(target), target: path.relative(out, target) || ".", repoUrl, scope: { exclude: [] }, gitMonths: 12, reader: "a new engineer who must make a change within a week" });
    yield* writeText(path.join(out, ".gitignore"), "build/\n");
    yield* writeText(path.join(out, "work", "README.md"), "Scratch space for mapper/verifier notes (findings.jsonl etc). Not rendered.\n");
    console.log(`atlas: created ${out}\nnext: cd ${path.relative(process.cwd(), out) || "."} && atlas analyze`);
})).pipe(described("creates an atlas directory for a target git checkout (default ./atlas-<name>)"));

const analyze = Command.make("analyze", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const t0 = Date.now();
    const g = yield* analyzeGraph(atlas);
    console.log(`graph: ${g.files} files, ${g.edges} import edges, ${g.modules} modules; adapters ${JSON.stringify(g.adapters)}`);
    const py = yield* run("python3", ["-I", path.join(ROOT, "lib/analyze/git_signals.py"), atlas.target, atlas.facts(), String(atlas.config.gitMonths ?? 12)]);
    console.log(py.code === 0 ? `git: ${py.stdout.trim()}` : `git: FAILED ${py.stderr.slice(-400)}`);
    if (yield* have("uv")) {
      const c = yield* run("uv", ["run", "-q", "--with", "igraph", "--with", "leidenalg", "--with", "scikit-learn", "python", "-I", path.join(ROOT, "lib/analyze/cluster.py"), atlas.facts()]);
      console.log(c.code === 0 ? `clusters: ${c.stdout.trim()}` : `clusters: FAILED ${c.stderr.slice(-400)}`);
    } else console.log("clusters: skipped (uv not found)");
    yield* writeSummary(atlas);
    const m = yield* generateModel(atlas);
    console.log(`model: ${m.components} generated components, ${m.relations} relations -> content/model/components.generated.c4`);
    const u = m.units;
    if (u) console.log("note" in u ? `model: componentsFrom "units": ${u.note}` : `model: units: ${u.services} service components, ${u.entries} entry elements, ${u.externals} external systems, ${u.relations} unit relations${u.unattributed ? ` (${u.unattributed} yields from shared code not drawn)` : ""}`);
    if (m.generatedContainers.length) console.log(`model: containers ${m.generatedContainers.join(", ")} are in atlas.json but not in the hand-owned .c4 files; declared them in components.generated.c4 (declare them in system.c4 to describe them)`);
    if (m.staleContainers.length) console.log(`model: containers ${m.staleContainers.join(", ")} are declared in the hand-owned .c4 files but not in atlas.json model.containers; no code maps to them`);
    if (m.unmatched.length) console.log(`model: ${m.unmatched.length} files match no model.components rule (placed by module): ${m.unmatched.slice(0, 12).join(", ")}${m.unmatched.length > 12 ? ", …" : ""}`);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Read facts/SUMMARY.md and facts/repo-map.md next.`);
}))).pipe(described("facts/: inventory, import graph, repo map, git signals, clusters, SUMMARY.md, and content/model/components.generated.c4 (atlas.json model.componentsFrom: folders | units)"));

const model = Flag.Boolean("model").pipe(Flag.withDefault(true), Flag.withDescription("--no-model skips the LikeC4 model"));
const checkCmd = Command.make("check", { model, warnings: bool("warnings") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* check(atlas, { model: c.model });
    report(r, c.warnings);
    if (r.problems.length) process.exitCode = 1;
}))).pipe(described("mechanical gate over content/ -> build/claims.jsonl (exit 1 on problems), including the architecture rules in content/rules.md"));

const refreshCmd = Command.make("refresh", { rev: Argument.String("rev").pipe(Argument.withDefault("HEAD")), relink: bool("relink") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* refresh(atlas, c.rev, { relink: c.relink });
    console.log(`refresh ${r.from.slice(0, 8)} -> ${r.to.slice(0, 8)}: ${r.changedFiles} files changed; ${r.ok} claims unchanged, ${r.moved.length} only moved${r.relinked != null ? ` (${r.relinked} citations relinked)` : ""}, ${r.stale.length} stale, ${r.gone.length} cite deleted files`);
    for (const s of r.stale.slice(0, 40)) console.log(`  stale ${s.id}: ${s.claim.slice(0, 100)}  [${s.evidence.join(", ")}]`);
    if (r.stale.length > 40) console.log(`  … ${r.stale.length - 40} more in build/refresh.json`);
}))).pipe(described("which claims went stale at <rev> (default HEAD of the target)"));

const build = Command.make("build", { model, warnings: bool("warnings"), force: bool("force") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* check(atlas, { model: c.model });
    report(r, c.warnings);
    if (r.problems.length && !c.force) return yield* new AtlasError({ message: `${r.problems.length} problems; fix them or pass --force to build anyway` });
    const s = yield* buildSite(atlas, { model: c.model });
    console.log(`site: ${s.out} (${s.pages} pages, ${s.walkthroughs} walkthroughs, ${s.views} views, viewer ${s.viewer ? "ok" : "absent"}, ${s.claims} claims)`);
}))).pipe(described("build/site (static); runs check first"));

const status = Command.make("status", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const has = (p: string, yes: string, no: string) => Effect.map(exists(p), (x) => (x ? yes : no));
    const n = (d: string, e?: string) => Effect.map(listFiles(d, e), (fs) => fs.length);
    const rows = yield* Effect.all([
      Effect.map(has(atlas.facts("SUMMARY.md"), "yes", "MISSING"), (v) => ["facts (atlas analyze)", v] as const),
      Effect.map(n(atlas.content("model"), ".c4"), (v) => ["model (.c4 files)", v] as const),
      Effect.map(n(atlas.content("pages"), ".md"), (v) => ["pages", v] as const),
      Effect.map(n(atlas.content("pages", "wiki"), ".md"), (v) => ["  wiki pages", v] as const),
      Effect.map(n(atlas.content("walkthroughs"), ".json"), (v) => ["walkthroughs", v] as const),
      Effect.map(n(atlas.content("views"), ".html"), (v) => ["views", v] as const),
      Effect.map(n(atlas.content("audits"), ".jsonl"), (v) => ["audits", v] as const),
      Effect.map(n(atlas.content("agent-files")), (v) => ["agent files", v] as const),
      Effect.map(has(atlas.content("rules.md"), "yes", "no"), (v) => ["rules (rules.md)", v] as const),
      Effect.map(n(atlas.content("evals"), ".json"), (v) => ["evals", v] as const),
      Effect.map(has(atlas.build("site", "index.html"), "yes", "no"), (v) => ["built site", v] as const),
    ]);
    for (const [k, v] of rows) console.log(`${k.padEnd(24)} ${v}`);
    console.log("\nPipeline: skills/codebase-atlas/SKILL.md lists the stages and what each one writes.");
}))).pipe(described("what exists, what is missing, what to do next"));

const brief = Command.make("brief", { stage: Argument.Literals("stage", fs.readdirSync(BRIEFS).map((x) => x.replace(/\.md$/, ""))) }, (c) => Effect.gen(function* () {
    let text = (yield* readText(path.join(BRIEFS, `${c.stage}.md`))).split("<codeatlas>").join(ROOT);
    const a = yield* AtlasDir.pipe(Effect.orDie, Effect.flatMap(loadAtlas), Effect.orElseSucceed(() => null));
    if (a) text = text.split("{{ATLAS}}").join(a.dir).split("{{TARGET}}").join(a.target).split("{{READER}}").join(a.config.reader ?? "a new engineer");
    process.stdout.write(text);
})).pipe(described("prints the subagent brief for a stage (see skills/)"));

const queryCmd = Command.make("query", {
  question: Argument.Literals("question", [...QUESTIONS.map((x) => x.q), "matrix"]),
  args: Argument.variadic(Argument.String("args")),
  thing: opt(Flag.String("thing").pipe(Flag.withDescription("the first argument, as a flag"))),
  to: opt(Flag.String("to").pipe(Flag.withDescription("path and why: the second argument, as a flag"))),
  focus: opt(Flag.String("focus").pipe(Flag.withDescription("map: the words to rank files toward"))),
  types: bool("types").pipe(Flag.withDescription("count type-only references")),
  tests: bool("tests").pipe(Flag.withDescription("include test files")),
  depth: opt(Flag.Int("depth").pipe(Flag.withDescription("blast: how many hops"))),
  limit: opt(Flag.Int("limit").pipe(Flag.withDescription("map: how many files"))),
  level: opt(Flag.String("level").pipe(Flag.withDescription("matrix: module | component | unit"))),
  json: bool("json"),
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* query(atlas, c.question, [...c.args], c);
    process.stdout.write((c.json && r.json !== undefined ? JSON.stringify(r.json, null, 2) : r.text) + "\n");
}))).pipe(described(`${QUESTIONS.map((x) => x.q).join(" | ")} | matrix (--json for agents); the site's explore.html, matrix.html and ![cap](query:…) embeds ask the same questions`));

const rules = Command.make("rules", { try: opt(Flag.String("try")), json: bool("json") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const file = atlas.content("rules.md");
    // --try "forbid: a -> b; edges: runtime" evaluates one draft rule block; `;` separates its lines.
    const only = c.try ? [{ id: "try", line: 0, statement: "(draft)", reason: "(draft)", block: { lines: c.try.split(/;|\n/).map((text) => ({ text, line: 0 })) } }] as RuleSection[] : undefined;
    if (!only && !(yield* exists(file))) return yield* new AtlasError({ message: `no ${file}; write one (see \`atlas brief rules\`) or pass --try "<rule>"` });
    const head = (yield* readText(atlas.facts("head.txt"))).trim();
    const r = runRules(yield* loadRuleFacts(atlas), head, only ? "" : yield* readText(file), { only });
    if (c.json) { process.stdout.write(JSON.stringify(r.rules, null, 2) + "\n"); return; }
    for (const p of r.problems.filter((p) => p.startsWith("rules.md:") && !/^rules\.md:\d+: [a-z0-9-]+: exception/.test(p))) console.log(p);
    for (const x of r.rules) {
      console.log(`\n${x.id}: ${x.status!.toUpperCase()}  (${x.checked} edges examined; ${x.violations.length} violations, ${x.exceptions.length} known exceptions)`);
      for (const e of x.errors) console.log(`  error: ${e}`);
      for (const [label, list] of [["violation", x.violations], ["exception", x.exceptions]] as const) for (const v of list) {
        console.log(`  ${label}: ${v.cycle ? `cycle ${v.cycle.join(" -> ")}` : `${v.from} -> ${v.to}`}${v.cycle ? `  (${v.members!.length} nodes in the cycle group: ${v.members!.join(", ")})` : v.count > 1 ? `  (${v.count} edges)` : ""}${v.reason ? `  — ${v.reason}` : ""}`);
        for (const e of v.evidence) console.log(`      ${e.file}:${e.line}  ${e.what}`);
      }
      for (const u of x.unusedExceptions) console.log(`  stale exception: ${u.from} -> ${u.to} (matches nothing; remove it)`);
    }
    const s = r.summary;
    console.log(`\n${s.rules} rules: ${s.holds} hold, ${s.excepted} hold with ${s.exceptions} known exceptions, ${s.violated} violated${s.invalid ? `, ${s.invalid} invalid` : ""}`);
    if (r.problems.length) process.exitCode = 1;
}))).pipe(described("evaluates content/rules.md (or one draft rule with --try \"<rule>\") and lists every violation"));

const reflexion = Command.make("reflexion", { level: opt(Flag.String("level")), class: opt(Flag.String("class")), evidence: Flag.Int("evidence").pipe(Flag.withDefault(5)), json: bool("json") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* writeReflexion(atlas, yield* exportModel(atlas));
    process.stdout.write((c.json ? JSON.stringify(r, null, 2) : reflexionText(r, { level: c.level, cls: c.class, evidence: c.evidence })) + "\n");
}))).pipe(described("declared model vs actual dependencies: convergences, divergences, absences (--level container|component, --class divergence)"));

const flowCmd = Command.make("flow", {
  entry: Argument.String("entry"),
  to: opt(Flag.String("to").pipe(Flag.withDescription("stop at this declaration, service, external system or table:<name>"))),
  via: opt(Flag.String("via").pipe(Flag.withDescription("a,b: declarations the flow must pass through"))),
  then: opt(Flag.String("then").pipe(Flag.withDescription("e2,e3: entry points that continue the flow, in order"))),
  max: opt(Flag.Int("max").pipe(Flag.withDescription("steps in the skeleton (default 12)"))),
  depth: opt(Flag.Int("depth").pipe(Flag.withDescription("call depth to trace (default 10)"))),
  cross: opt(Flag.String("cross").pipe(Flag.withDescription("queue tables to cross: N for the last hop, or a,b,c per hop"))),
  noCross: bool("no-cross").pipe(Flag.withDescription("cross no queue tables")),
  id: opt(Flag.String("id")), tree: bool("tree").pipe(Flag.withDescription("print every traced hop")), json: bool("json"),
  out: opt(Flag.String("out")), force: bool("force").pipe(Flag.withDescription("replace an existing skeleton")),
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* flow(atlas, c.entry, c);
    if (c.json) { process.stdout.write(JSON.stringify(r.walkthrough, null, 1) + "\n"); return; }
    console.log(r.text);
    console.log(`\nskeleton: ${path.relative(process.cwd(), yield* writeFlow(atlas, r, c))} (${r.walkthrough.steps.length} steps, ${r.boundaries.length} boundaries); write its text, then copy it to content/walkthroughs/${r.id}.json`);
}))).pipe(described("walkthrough skeleton from the call graph -> work/flows/<id>.json"));

const diffCmd = Command.make("diff", { range: Argument.String("range").pipe(Argument.withDefault("HEAD~1..HEAD")), id: opt(Flag.String("id")), json: bool("json") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* diff(atlas, c.range, { id: c.id });
    const page = atlas.build("changes", `${r.id}.html`);
    yield* writeText(page, yield* standalonePage(atlas, r));
    if (c.json) { process.stdout.write(JSON.stringify(r, null, 1) + "\n"); return; }
    console.log(diffText(r));
    console.log(`page: ${path.relative(process.cwd(), page)} (one file; \`atlas build\` also adds it to the site)`);
}))).pipe(described("what a change (<base>..<head>) does to the architecture, with no agent: touched components, new and removed dependencies, blast radius, new cycles, rules and divergences, missing co-change partners -> facts/changes/<id>.json and build/changes/<id>.html"));

function report(r: CheckResult, warnings: boolean) {
  const pages = Object.entries(r.stats);
  console.log(`check @ ${r.head.slice(0, 8)}: ${r.claims} claims across ${pages.length} pages/walkthroughs${r.model ? `; model ${r.model.items} items ${JSON.stringify(r.model.sources)}` : ""}`);
  const v = Object.entries(r.verdicts).filter(([, n]) => n);
  if (v.length) console.log(`audits: ${v.map(([k, n]) => `${n} ${k}`).join(", ")}`);
  const u = pages.reduce((a, [, s]) => a + s.unverified, 0);
  if (u) console.log(`UNVERIFIED markers: ${u}`);
  if (r.rules) console.log(`rules: ${r.rules.rules} (${r.rules.holds} hold, ${r.rules.excepted} hold with ${r.rules.exceptions} known exceptions, ${r.rules.violated} violated${r.rules.invalid ? `, ${r.rules.invalid} invalid` : ""}); details in build/rules.json and \`atlas rules\``);
  // Reflexion warnings fold into one count line (`atlas reflexion` or --warnings lists them); others print.
  const rx = (r.warnings ?? []).filter((w) => w.startsWith("reflexion "));
  const other = (r.warnings ?? []).filter((w) => !w.startsWith("reflexion "));
  if (rx.length && !warnings) {
    const n: Record<string, number> = {};
    for (const w of rx) { const k = w.match(/^reflexion (\S+ \(\S+\))/)?.[1] ?? "other"; n[k] = (n[k] ?? 0) + 1; }
    console.log(`reflexion: ${Object.entries(n).map(([k, c]) => `${c} ${k}`).join(", ")}; \`atlas reflexion\` or --warnings lists them`);
  }
  for (const w of warnings ? r.warnings : other.slice(0, 12)) console.log("warning: " + w);
  if (!warnings && other.length > 12) console.log(`  … ${other.length - 12} more warnings (--warnings lists them)`);
  console.log(r.problems.length ? `${r.problems.length} problems:` : "no problems");
  for (const p of r.problems.slice(0, 60)) console.log("  " + p);
  if (r.problems.length > 60) console.log(`  … ${r.problems.length - 60} more`);
}

const atlas = Command.make("atlas").pipe(
  Command.withSubcommands([init, analyze, checkCmd, rules, refreshCmd, build, status, brief, queryCmd, reflexion, diffCmd, flowCmd]),
  Command.withGlobalFlags([AtlasDir]),
);
readJSON(path.join(ROOT, "package.json")).pipe(
  Effect.flatMap((pkg) => Command.run(atlas, { version: pkg.version })),
  Effect.catchDefect((e) => Effect.fail(new AtlasError({ message: e instanceof Error ? e.message : String(e) }))),
  Effect.catchTag("AtlasError", (e) => Effect.sync(() => { console.error(`atlas: ${e.message}`); process.exitCode = 1; })),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
