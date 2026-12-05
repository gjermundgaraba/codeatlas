#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Argument, Command, Flag } from "effect/cli";
import { AtlasError, ROOT, type AtlasConfig } from "../lib/core/config.ts";
import { AtlasDir, bool, described, opt, withAtlas } from "../lib/core/cli.ts";
import { exists, listFiles, makeDirectory, readJSON, readText, realPath, run, writeJSON, writeText } from "../lib/core/io.ts";
import { TECHNIQUES, proseFiles } from "../lib/techniques/index.ts";
import type { Status } from "../lib/techniques/technique.ts";

const BRIEFS = path.join(ROOT, "skills", "codebase-atlas", "briefs");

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
    for (const d of ["facts", "content/pages", "content/audits", ...TECHNIQUES.flatMap((t) => (t.content ?? []).map((x) => `content/${x.dir}`)), "work"]) yield* makeDirectory(path.join(out, d));
    yield* writeJSON(path.join(out, "atlas.json"), { name: c.name ?? path.basename(target), target: path.relative(yield* realPath(out), target) || ".", repoUrl, scope: { exclude: [] }, gitMonths: 12, reader: "a new engineer who must make a change within a week" } satisfies AtlasConfig);
    yield* writeText(path.join(out, ".gitignore"), "build/\n");
    yield* writeText(path.join(out, "work", "README.md"), "Scratch space for stage notes. Not rendered.\n");
    console.log(`atlas: created ${out}\nnext: cd ${path.relative(process.cwd(), out) || "."} && atlas analyze`);
})).pipe(described("creates an atlas directory for a target git checkout (default ./atlas-<name>)"));

const analyze = Command.make("analyze", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const { analyzeGraph } = yield* Effect.promise(() => import("../lib/facts/analyze/graph.ts"));
    const { analyzeGit } = yield* Effect.promise(() => import("../lib/facts/analyze/git-signals.ts"));
    const { writeSummary } = yield* Effect.promise(() => import("../lib/facts/analyze/summary.ts"));
    const t0 = Date.now();
    const g = yield* analyzeGraph(atlas);
    console.log(`graph: ${Object.keys(g.files).length} files, ${g.edges.length} import edges, ${g.modules} modules; adapters ${JSON.stringify(g.adapters)}`);
    console.log(`git: ${JSON.stringify(yield* analyzeGit(atlas, g.files, g.edges))}`);
    const c = yield* Effect.option(run("uv", ["run", "-q", "--with", "igraph", "--with", "leidenalg", "--with", "scikit-learn", "python", "-I", path.join(ROOT, "lib/facts/analyze/cluster.py"), atlas.facts()]));
    if (Option.isNone(c)) console.log("clusters: skipped (uv not found)");
    else console.log(c.value.code === 0 ? `clusters: ${c.value.stdout.trim()}` : `clusters: FAILED ${c.value.stderr.slice(-400)}`);
    yield* writeSummary(atlas);
    for (const t of TECHNIQUES) if (t.analyze) for (const line of yield* t.analyze(atlas, g.inScope)) console.log(line);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Read facts/SUMMARY.md and facts/repo-map.md next.`);
}))).pipe(described("facts/: inventory, import graph, repo map, git signals, clusters, SUMMARY.md, and content/model/components.generated.c4 (atlas.json model.componentsFrom: folders | units)"));

const checkCmd = Command.make("check", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const { check, checkText } = yield* Effect.promise(() => import("../lib/check.ts"));
    const r = yield* check(atlas);
    console.log(checkText(r));
    if (r.problems.length) process.exitCode = 1;
}))).pipe(described("mechanical gate over content/ -> build/claims.jsonl (exit 1 on problems), including the architecture rules in content/rules.md"));

const refreshCmd = Command.make("refresh", { rev: Argument.String("rev").pipe(Argument.withDefault("HEAD"), Argument.withDescription("the target commit to compare the atlas with (default HEAD)")), relink: bool("relink", "move citations whose lines only moved to their new lines") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { refresh } = yield* Effect.promise(() => import("../lib/claims/refresh.ts"));
    const r = yield* refresh(atlas, c.rev, { relink: c.relink, prose: proseFiles.map((f) => f.file) });
    console.log(`refresh ${r.from.slice(0, 8)} -> ${r.to.slice(0, 8)}: ${r.changedFiles} files changed; ${r.ok} claims unchanged, ${r.moved.length} only moved${r.relinked != null ? ` (${r.relinked} citations relinked)` : ""}, ${r.stale.length} stale, ${r.gone.length} cite deleted files`);
    for (const s of r.stale.slice(0, 40)) console.log(`  stale ${s.id}: ${s.claim.slice(0, 100)}  [${s.evidence.join(", ")}]`);
    if (r.stale.length > 40) console.log(`  … ${r.stale.length - 40} more in build/refresh.json`);
}))).pipe(described("which claims went stale at <rev> (default HEAD of the target)"));

const build = Command.make("build", { force: bool("force", "build even when check finds problems") }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { check, checkText } = yield* Effect.promise(() => import("../lib/check.ts"));
    const { buildSite } = yield* Effect.promise(() => import("../lib/site/build.ts"));
    const r = yield* check(atlas);
    console.log(checkText(r));
    if (r.problems.length && !c.force) return yield* new AtlasError({ message: `${r.problems.length} problems; fix them or pass --force to build anyway` });
    console.log(yield* buildSite(atlas, r));
}))).pipe(described("build/site (static); runs check first"));

const status = Command.make("status", {}, () => withAtlas((atlas) => Effect.gen(function* () {
    const n = (d: string, e?: string) => Effect.map(listFiles(d, e), (fs) => fs.length);
    const rows: [string, string | number][] = [
      ["facts (atlas analyze)", (yield* exists(atlas.facts("SUMMARY.md"))) ? "yes" : "MISSING"],
      ["pages", yield* n(atlas.content("pages"), ".md")],
      ["wiki pages", yield* n(atlas.content("pages", "wiki"), ".md")],
      ["audits", yield* n(atlas.content("audits"), ".jsonl")],
      ["built site", (yield* exists(atlas.build("site", "index.html"))) ? "yes" : "no"],
    ];
    const texts: string[] = [];
    for (const t of TECHNIQUES) {
      for (const c of t.content ?? []) rows.push([`${c.dir}${c.ext ? ` (${c.ext})` : ""}`, yield* n(atlas.content(c.dir), c.ext)]);
      const s: Status = t.status ? yield* t.status(atlas) : {};
      rows.push(...(s.rows ?? []));
      if (s.text) texts.push(s.text);
    }
    console.log([rows.map(([k, v]) => `${k.padEnd(24)} ${v}`).join("\n"), ...texts].join("\n\n"));
    console.log("\nPipeline: skills/codebase-atlas/SKILL.md lists the stages and what each one writes.");
}))).pipe(described("what exists, what is missing, what to do next, and where the last run's time went"));

const brief = Command.make("brief", { stage: Argument.Literals("stage", fs.readdirSync(BRIEFS).map((x) => x.replace(/\.md$/, ""))).pipe(Argument.withDescription("the stage whose brief to print")) }, (c) => withAtlas((a) => Effect.gen(function* () {
    const parts = (yield* readText(path.join(BRIEFS, `${c.stage}.md`))).split(/^\{\{([A-Z]+)\}\}$/m);
    const text = (yield* Effect.forEach(parts, (s, i) => (i % 2 ? Effect.map(readText(path.join(BRIEFS, "..", `${s.toLowerCase()}.md`)), (t) => t.trimEnd()) : Effect.succeed(s)))).join("");
    process.stdout.write(text.split("<codeatlas>").join(ROOT).split("{{ATLAS}}").join(a.dir).split("{{TARGET}}").join(a.target).split("{{STAGE}}").join(c.stage).split("{{READER}}").join(a.config.reader ?? "a new engineer"));
}))).pipe(described("prints the subagent brief for a stage (see skills/)"));

const atlas = Command.make("atlas").pipe(
  Command.withSubcommands([init, analyze, checkCmd, refreshCmd, build, status, brief, ...TECHNIQUES.flatMap((t) => t.commands ?? [])]),
  Command.withGlobalFlags([AtlasDir]),
);
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; });
readJSON(path.join(ROOT, "package.json")).pipe(
  Effect.flatMap((pkg) => Command.run(atlas, { version: pkg.version })),
  Effect.catchTag("AtlasError", (e) => Effect.sync(() => { console.error(`atlas: ${e.message}`); process.exitCode = 1; })),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
