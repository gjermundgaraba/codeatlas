#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import { AtlasError, ROOT, plural, sample, type AtlasConfig } from "../lib/util.ts";
import { exists, listFiles, loadAtlas, makeDirectory, readJSON, readText, realPath, remove, run, writeJSON, writeText, type Atlas } from "../lib/io.ts";
import { loadFacts } from "../lib/load-facts.ts";
import { analyzeGraph } from "../lib/analyze/graph.ts";
import { analyzeGit } from "../lib/analyze/git-signals.ts";
import { REFLEXION_CLASSES, REFLEXION_LEVELS } from "../lib/facts.ts";
import { writeSummary } from "../lib/analyze/summary.ts";
import { generateModel } from "../lib/analyze/model.ts";
import { check, type CheckResult } from "../lib/check.ts";
import { refresh } from "../lib/refresh.ts";
import { buildSite } from "../lib/site.ts";
import { query } from "../lib/query.ts";
import { LEVEL_NAMES, QUESTIONS } from "../lib/query-core.ts";
import { describeRules, draftRule, parseRules, ruleFacts, runRules, violationLabel, type Violation } from "../lib/rules.ts";
import { describeAudits } from "../lib/content.ts";
import { describeReflexion, packagesText, reflexionPackages, reflexionText, writeReflexion } from "../lib/reflexion.ts";
import { drawnView, drawnViewText, loadModel, loadValidModel, modelStyles, viewerLayout } from "../lib/model-views.ts";
import { flow, writeFlow } from "../lib/flow.ts";
import { diff, diffText } from "../lib/diff.ts";
import { changePage, diagramImage, standalonePage } from "../lib/diff-site.ts";

const BRIEFS = path.join(ROOT, "skills", "codebase-atlas", "briefs");
const opt = <A>(f: Flag.Flag<A>) => f.pipe(Flag.optional, Flag.map(Option.getOrUndefined));
const bool = (name: string, description: string) => Flag.Boolean(name).pipe(Flag.withDefault(false), Flag.withDescription(description));
const json = bool("json", "print the result as JSON, for agents");
const AtlasDir = GlobalFlag.Setting("atlas")({ flag: opt(Flag.String("atlas").pipe(Flag.withFallbackConfig(Config.String("ATLAS_DIR")), Flag.withDescription("the atlas directory (default: $ATLAS_DIR, else cwd or its parents)"))) });
const withAtlas = <A, E, R>(f: (atlas: Atlas) => Effect.Effect<A, E, R>) => AtlasDir.pipe(Effect.orDie, Effect.flatMap(loadAtlas), Effect.flatMap(f));
const described = (text: string) => Command.withDescription(text);

const init = Command.make("init", {
  target: Argument.String("target-repo").pipe(Argument.withDescription("the git checkout the atlas describes")),
  out: opt(Flag.String("out").pipe(Flag.withDescription("the atlas directory to create (default ./atlas-<name>)"))),
  name: opt(Flag.String("name").pipe(Flag.withDescription("the name the site shows (default the checkout's directory name)"))),
  repoUrl: opt(Flag.String("repo-url").pipe(Flag.withDescription("the GitHub URL citations link to (default from the origin remote)"))),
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
    yield* writeJSON(path.join(out, "atlas.json"), { name: c.name ?? path.basename(target), target: path.relative(yield* realPath(out), yield* realPath(target)) || ".", repoUrl, scope: { exclude: [] }, gitMonths: 12, reader: "a new engineer who must make a change within a week" } satisfies AtlasConfig);
    yield* writeText(path.join(out, ".gitignore"), "build/\n");
    yield* writeText(path.join(out, "work", "README.md"), "Scratch space for stage notes. Not rendered.\n");
    console.log(`atlas: created ${out}\nnext: cd ${path.relative(process.cwd(), out) || "."} && atlas analyze`);
})).pipe(described("creates an atlas directory for a target git checkout (default ./atlas-<name>)"));

const analyze = Command.make("analyze", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const t0 = Date.now();
    const g = yield* analyzeGraph(atlas);
    console.log(`graph: ${Object.keys(g.files).length} files, ${g.edges.length} import edges, ${g.modules} modules; adapters ${JSON.stringify(g.adapters)}`);
    console.log(`git: ${JSON.stringify(yield* analyzeGit(atlas, g.files, g.edges))}`);
    const c = yield* Effect.option(run("uv", ["run", "-q", "--with", "igraph", "--with", "leidenalg", "--with", "scikit-learn", "python", "-I", path.join(ROOT, "lib/analyze/cluster.py"), atlas.facts()]));
    if (Option.isNone(c)) console.log("clusters: skipped (uv not found)");
    else console.log(c.value.code === 0 ? `clusters: ${c.value.stdout.trim()}` : `clusters: FAILED ${c.value.stderr.slice(-400)}`);
    yield* writeSummary(atlas);
    const m = yield* generateModel(atlas, g.inScope);
    console.log(`model: ${m.components} generated components, ${m.relations} relations -> content/model/components.generated.c4`);
    const u = m.units;
    if (u) console.log("note" in u ? `model: componentsFrom "units": ${u.note}` : `model: units: ${u.components} components from services, ${u.entries} entry elements, ${u.externals} external systems, ${u.relations} unit relations${u.unattributed ? ` (${u.unattributed} needs from shared code not drawn)` : ""}`);
    console.log(`model: ${m.unmatched.length} unplaced files${m.unmatched.length ? `: ${sample(m.unmatched, 12)}` : ""}`);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Read facts/SUMMARY.md and facts/repo-map.md next.`);
}))).pipe(described("facts/: inventory, import graph, repo map, git signals, clusters, SUMMARY.md, and content/model/components.generated.c4 (atlas.json model.componentsFrom: folders | units)"));

const model = Flag.Boolean("model").pipe(Flag.withDefault(true), Flag.withDescription("--no-model skips the LikeC4 model"));
const checkCmd = Command.make("check", { model }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* check(atlas, { model: c.model });
    report(r);
    if (r.problems.length) process.exitCode = 1;
}))).pipe(described("mechanical gate over content/ -> build/claims.jsonl (exit 1 on problems), including the architecture rules in content/rules.md"));

const refreshCmd = Command.make("refresh", { rev: Argument.String("rev").pipe(Argument.withDefault("HEAD"), Argument.withDescription("the target commit to compare the atlas with (default HEAD)")), relink: bool("relink", "move citations whose lines only moved to their new lines") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* refresh(atlas, c.rev, { relink: c.relink });
    console.log(`refresh ${r.from.slice(0, 8)} -> ${r.to.slice(0, 8)}: ${r.changedFiles} files changed; ${r.ok} claims unchanged, ${r.moved.length} only moved${r.relinked != null ? ` (${r.relinked} citations relinked)` : ""}, ${r.stale.length} stale, ${r.gone.length} cite deleted files`);
    for (const s of r.stale.slice(0, 40)) console.log(`  stale ${s.id}: ${s.claim.slice(0, 100)}  [${s.evidence.join(", ")}]`);
    if (r.stale.length > 40) console.log(`  … ${r.stale.length - 40} more in build/refresh.json`);
}))).pipe(described("which claims went stale at <rev> (default HEAD of the target)"));

const build = Command.make("build", { model, force: bool("force", "build even when check finds problems") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* check(atlas, { model: c.model });
    report(r);
    if (r.problems.length && !c.force) return yield* new AtlasError({ message: `${r.problems.length} problems; fix them or pass --force to build anyway` });
    const s = yield* buildSite(atlas, { model: r.model !== null, claims: r.claims, audits: r.audits, rules: r.rules, reflexion: r.model?.reflexion ?? null });
    console.log(`site: ${s.out} (${s.pages} pages, ${s.walkthroughs} walkthroughs, ${s.views} views, viewer ${s.viewer ? "ok" : "absent"}, ${s.claims} claims)`);
}))).pipe(described("build/site (static); runs check first"));

const status = Command.make("status", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const has = (p: string, yes: string, no: string) => Effect.map(exists(p), (x) => (x ? yes : no));
    const n = (d: string, e?: string) => Effect.map(listFiles(d, e), (fs) => fs.length);
    const views = yield* loadModel(atlas).pipe(
      Effect.map((m) => {
        const ids: string[] = Object.values<any>(m?.model.views ?? {}).filter((v) => v.sourcePath).map((v) => v.id);
        return `${ids.length}${ids.length ? `: ${ids.join(", ")}` : ""}`;
      }),
      Effect.catchTag("ModelInvalid", (e) => Effect.succeed(`model invalid (${plural(e.errors.length, "error")}; \`atlas check\` lists them)`)));
    const rows: [string, string | number][] = [
      ["facts (atlas analyze)", yield* has(atlas.facts("SUMMARY.md"), "yes", "MISSING")],
      ["model (.c4 files)", yield* n(atlas.content("model"), ".c4")],
      ["  model views", views],
      ["pages", yield* n(atlas.content("pages"), ".md")],
      ["  wiki pages", yield* n(atlas.content("pages", "wiki"), ".md")],
      ["walkthroughs", yield* n(atlas.content("walkthroughs"), ".json")],
      ["views", (yield* n(atlas.content("views"), ".json")) + (yield* n(atlas.content("views"), ".html"))],
      ["audits", yield* n(atlas.content("audits"), ".jsonl")],
      ["agent files", yield* n(atlas.content("agent-files"))],
      ["rules (rules.md)", yield* has(atlas.content("rules.md"), "yes", "no")],
      ["evals", yield* n(atlas.content("evals"), ".json")],
      ["built site", yield* has(atlas.build("site", "index.html"), "yes", "no")],
    ];
    for (const [k, v] of rows) console.log(`${k.padEnd(24)} ${v}`);
    console.log("\nPipeline: skills/codebase-atlas/SKILL.md lists the stages and what each one writes.");
}))).pipe(described("what exists, what is missing, what to do next"));

const brief = Command.make("brief", { stage: Argument.Literals("stage", fs.readdirSync(BRIEFS).map((x) => x.replace(/\.md$/, ""))).pipe(Argument.withDescription("the stage whose brief to print")) }, (c) => withAtlas((a) => Effect.gen(function* () {
    const parts = (yield* readText(path.join(BRIEFS, `${c.stage}.md`))).split(/^\{\{([A-Z]+)\}\}$/m);
    const text = (yield* Effect.forEach(parts, (s, i) => (i % 2 ? Effect.map(readText(path.join(BRIEFS, "..", `${s.toLowerCase()}.md`)), (t) => t.trimEnd()) : Effect.succeed(s)))).join("");
    process.stdout.write(text.split("<codeatlas>").join(ROOT).split("{{ATLAS}}").join(a.dir).split("{{TARGET}}").join(a.target).split("{{READER}}").join(a.config.reader ?? "a new engineer"));
}))).pipe(described("prints the subagent brief for a stage (see skills/)"));

const queryCmd = Command.make("query", {
  question: Argument.Literals("question", [...QUESTIONS.map((x) => x.q), "matrix"]).pipe(Argument.withDescription(`what to ask. ${QUESTIONS.map((x) => `${x.q}: ${x.help}`).join(" ")} matrix: the layered dependency matrix.`)),
  args: Argument.variadic(Argument.String("args")).pipe(Argument.withDescription("the question's things: a file, module, declaration, service or external system, and for path and why a second one; map takes words")),
  thing: opt(Flag.String("thing").pipe(Flag.withDescription("the first argument, as a flag"))),
  to: opt(Flag.String("to").pipe(Flag.withDescription("path and why: the second argument, as a flag"))),
  focus: opt(Flag.String("focus").pipe(Flag.withDescription("map: the words to rank files toward"))),
  types: bool("types", "count type-only references"),
  tests: bool("tests", "include test files"),
  depth: opt(Flag.Int("depth").pipe(Flag.withDescription("blast: how many hops"))),
  limit: opt(Flag.Int("limit").pipe(Flag.withDescription("map: how many files"))),
  level: opt(Flag.Literals("level", LEVEL_NAMES).pipe(Flag.withDescription("matrix: which groups to compare"))),
  json,
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* query(atlas, c.question, [...c.args], c);
    process.stdout.write((c.json && r.json !== undefined ? JSON.stringify(r.json, null, 2) : r.text) + "\n");
}))).pipe(described(`${QUESTIONS.map((x) => x.q).join(" | ")} | matrix (--json for agents); the site's explore.html, matrix.html and ![cap](query:…) embeds ask the same questions`));

const rules = Command.make("rules", { try: opt(Flag.String("try").pipe(Flag.withDescription("evaluate this one rule instead of content/rules.md, such as \"forbid: path:src/a/** -> package:pg; tests: include\""))), json }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const file = atlas.content("rules.md");
    if (!c.try && !(yield* exists(file))) return yield* new AtlasError({ message: `no ${file}; write one (see \`atlas brief rules\`) or pass --try "<rule>"` });
    const facts = yield* loadFacts(atlas);
    const r = runRules(ruleFacts(facts), facts.head, c.try ? draftRule(c.try) : parseRules(yield* readText(file)));
    if (c.json) { process.stdout.write(JSON.stringify(r.rules, null, 2) + "\n"); return; }
    for (const p of r.parseProblems) console.log(p);
    const show = (label: string, v: Violation, indent: string) => {
      console.log(`${indent}${label}${violationLabel(v)}${v.cycle ? `  (a group of ${v.members!.length} joined by ${v.count} edges: ${v.members!.join(", ")})` : v.count > 1 ? `  (${v.count} edges)` : ""}`);
      for (const e of v.evidence) console.log(`${indent}    ${e.file}:${e.line}  ${e.what}`);
      if (v.cycle && v.count > v.evidence.length) console.log(`${indent}    … ${v.count - v.evidence.length} more edges inside the group`);
    };
    for (const x of r.rules) {
      console.log(`\n${x.id}: ${x.status!.toUpperCase()}  (${x.checked} edges examined${x.skippedTests ? `, ${x.skippedTests} from test files skipped (tests: include checks them)` : ""}; ${plural(x.violations.length, "violation")}, ${plural(x.exceptions.length, "known exception")})`);
      for (const e of x.errors) console.log(`  error: ${e}`);
      for (const v of x.violations) show("violation: ", v, "  ");
      for (const e of x.exceptions) {
        console.log(`  exception at ${e.at}: ${e.from} -> ${e.to}  — ${e.reason}`);
        for (const v of e.excused) show("", v, "    ");
      }
      for (const e of x.staleExceptions) console.log(`  stale exception at ${e.at}: ${e.from} -> ${e.to} (matches nothing; remove it)`);
    }
    console.log(`\n${plural(r.summary.rules, "rule")}: ${describeRules(r.summary)}`);
    if (r.problems.length) process.exitCode = 1;
}))).pipe(described("evaluates content/rules.md (or one draft rule with --try \"<rule>\") and lists every violation"));

const reflexion = Command.make("reflexion", {
  level: opt(Flag.Literals("level", REFLEXION_LEVELS).pipe(Flag.withDescription("list the rows of this level only (default every level that has rows)"))),
  class: opt(Flag.Literals("class", REFLEXION_CLASSES).pipe(Flag.withDescription("list the rows of this class only (default drift, absences and unjudged divergences)"))),
  evidence: Flag.Int("evidence").pipe(Flag.withDefault(5), Flag.withDescription("file:line examples to print under each row (default 5)")),
  packages: bool("packages", "instead of the rows, list each external package the code imports with the components that import it (with --json too)"),
  json,
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    if (c.packages) {
      const packages = reflexionPackages(atlas.config, yield* loadFacts(atlas));
      process.stdout.write((c.json ? JSON.stringify(packages, null, 2) : packagesText(packages)) + "\n");
      return;
    }
    const m = yield* loadValidModel(atlas);
    const r = yield* writeReflexion(atlas, m?.model ?? null, yield* loadFacts(atlas));
    process.stdout.write((c.json ? JSON.stringify(r, null, 2) : reflexionText(r, { level: c.level, cls: c.class, evidence: c.evidence })) + "\n");
}))).pipe(described("declared model vs actual dependencies: drift, unjudged divergences, absences, undocumented and convergences (--level container|component|unit, --class drift). Each regex in atlas.json reflexion.bind[].imports is tested against an import's full path, so ^@scope/pkg/sub matches a subpath import"));

const modelCmd = Command.make("model", { views: Argument.variadic(Argument.String("view")).pipe(Argument.withDescription("the view ids to list (default every view)")) }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const m = yield* loadValidModel(atlas);
    if (!m) return yield* new AtlasError({ message: "no .c4 files in content/model" });
    const views = Object.values<any>(m.model.views).filter((v) => v.sourcePath);
    const unknown = c.views.filter((id) => !views.some((v) => v.id === id));
    if (unknown.length) return yield* new AtlasError({ message: `no model view ${unknown.join(", ")}; the views are ${views.map((v) => v.id).join(", ")}` });
    const parsed = new Map(m.parsedViews.map((v) => [v.id, v]));
    const styles = modelStyles(m.model);
    const drawn = yield* Effect.forEach(views.filter((v) => !c.views.length || c.views.includes(v.id)), (v) => Effect.map(viewerLayout(v, styles), (laid) => drawnViewText(drawnView(laid, parsed.get(v.id)))));
    console.log(drawn.join("\n\n"));
}))).pipe(described("what each model view draws: its nodes and edges, the nodes it draws with no edge, and the edges its rules name that LikeC4 left out"));

const flowCmd = Command.make("flow", {
  entry: Argument.String("entry"),
  to: opt(Flag.String("to").pipe(Flag.withDescription("a,b: where the flow ends: each hop stops at the first of these declarations, services, external systems, outside routes or table:<name> it reaches"))),
  via: opt(Flag.String("via").pipe(Flag.withDescription("a,b: declarations the flow must pass through"))),
  then: opt(Flag.String("then").pipe(Flag.withDescription("e2,e3: entry points that continue the flow, in order"))),
  max: opt(Flag.Int("max").pipe(Flag.withDescription("steps besides the path's ends in the skeleton (default 12)"))),
  depth: opt(Flag.Int("depth").pipe(Flag.withDescription("call depth to trace (default 16)"))),
  noCross: bool("no-cross", "cross no queue tables"),
  id: opt(Flag.String("id").pipe(Flag.withDescription("the walkthrough id (default from the entry)"))),
  tree: bool("tree", "print every traced hop, and write no skeleton"), json,
  out: opt(Flag.String("out").pipe(Flag.withDescription("where to write the skeleton (default work/flows/<id>.json)"))),
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* flow(atlas, c.entry, c);
    if (c.json) { process.stdout.write(JSON.stringify(r.walkthrough, null, 1) + "\n"); return; }
    console.log(r.text);
    if (c.tree) return;
    console.log(`\nskeleton: ${path.relative(process.cwd(), yield* writeFlow(atlas, r, c))} (${r.walkthrough.steps.length} steps, ${r.walkthrough.steps.flatMap((s) => s.branches ?? []).length} branches, ${r.boundaries.length} boundaries on steps and branches); write its text, then copy it to content/walkthroughs/${r.id}.json`);
}))).pipe(described("walkthrough skeleton from the call graph -> work/flows/<id>.json"));

const diffCmd = Command.make("diff", { range: Argument.String("range").pipe(Argument.withDefault("HEAD~1..HEAD"), Argument.withDescription("<base>..<head> in the target (default HEAD~1..HEAD)")), id: opt(Flag.String("id").pipe(Flag.withDescription("the change page id (default from the range)"))), title: opt(Flag.String("title").pipe(Flag.withDescription("the page title, such as the pull request's (default the head commit's subject)"))), json }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const r = yield* diff(atlas, c.range, { id: c.id, title: c.title });
    const page = atlas.build("changes", `${r.id}.html`), image = atlas.build("changes", `${r.id}.svg`);
    const drawn = yield* changePage(atlas, r);
    yield* writeText(page, yield* standalonePage(atlas, r, drawn));
    yield* (drawn.svg ? writeText(image, yield* diagramImage(drawn.svg)) : remove(image));
    if (c.json) { process.stdout.write(JSON.stringify(r, null, 1) + "\n"); return; }
    console.log(diffText(r));
    console.log(`page: ${path.relative(process.cwd(), page)} (one file; \`atlas build\` also adds it to the site)`);
}))).pipe(described("what a change (<base>..<head>) does, with no agent: the declarations and files it adds, edits and removes and their callers, new and removed dependencies, blast radius, new cycles, rules and divergences, missing co-change partners -> facts/changes/<id>.json and build/changes/<id>.html and .svg (the diagram alone)"));

function report(r: CheckResult) {
  console.log(`check @ ${r.head.slice(0, 8)}: ${plural(r.claims.length, "claim")}`);
  const problems = r.problems.filter((p) => !p.pending), pending = r.problems.filter((p) => p.pending);
  for (const at of new Set([...r.files.map((f) => f.at), ...r.problems.map((p) => p.file)])) {
    const f = r.files.find((x) => x.at === at), mine = problems.filter((p) => p.file === at).length, waiting = pending.filter((p) => p.file === at).length;
    console.log(`  ${at}: ${[f?.claims !== undefined && plural(f.claims, "claim"), f?.size, mine ? plural(mine, "problem") : "no problems", waiting && `${waiting} pending`].filter(Boolean).join("; ")}`);
  }
  if (r.modelSkipped) console.log(`model: not checked (--no-model): model evidence, reflexion and ${r.modelSkipped.length} model: embeds${r.modelSkipped.length ? ` (${r.modelSkipped.join(", ")})` : ""}, and build/claims.jsonl keeps the model claims of the last full check`);
  if (r.audits.length) console.log(`audits: ${describeAudits(r.audits)}`);
  if (r.unverified) console.log(`UNVERIFIED markers: ${r.unverified}`);
  if (r.todos.length) console.log(`TODO markers: ${r.todos.length} (${r.todos.join(", ")})`);
  if (r.rules) console.log(`rules: ${r.rules.summary.rules} (${describeRules(r.rules.summary)}); details in build/rules.json and \`atlas rules\``);
  const rx = r.model?.reflexion;
  const found = rx && describeReflexion(rx);
  if (found) console.log(`reflexion: ${found}; \`atlas reflexion --class <class>\` lists them`);
  console.log(problems.length ? `${problems.length} problems:` : "no problems");
  for (const p of problems.slice(0, 60)) console.log("  " + p.text);
  if (problems.length > 60) console.log(`  … ${problems.length - 60} more`);
  if (pending.length) console.log(`${pending.length} pending, waiting on content not written yet or divergences and absences not judged yet; check exits 1 until then:`);
  for (const p of pending) console.log("  " + p.text);
}

const atlas = Command.make("atlas").pipe(
  Command.withSubcommands([init, analyze, checkCmd, rules, refreshCmd, build, status, brief, queryCmd, reflexion, modelCmd, diffCmd, flowCmd]),
  Command.withGlobalFlags([AtlasDir]),
);
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; });
readJSON(path.join(ROOT, "package.json")).pipe(
  Effect.flatMap((pkg) => Command.run(atlas, { version: pkg.version })),
  Effect.catchTag("AtlasError", (e) => Effect.sync(() => { console.error(`atlas: ${e.message}`); process.exitCode = 1; })),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
