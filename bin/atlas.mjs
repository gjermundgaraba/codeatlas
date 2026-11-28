#!/usr/bin/env node
// atlas: deterministic facts + grounded content + a static site, for one target repository.
//
//   atlas init <target-repo> [--out <atlas-dir>] [--name N] [--repo-url URL]
//   atlas analyze            facts/: inventory, import graph, repo map, git signals, clusters, SUMMARY.md,
//                            and content/model/components.generated.c4
//   atlas check              mechanical gate over content/ -> build/claims.jsonl (exit 1 on problems)
//   atlas refresh [rev]      which claims went stale at <rev> (default HEAD of the target); --relink
//   atlas build              build/site (static); runs check first
//   atlas status             what exists, what is missing, what to do next
//   atlas brief <stage>      prints the subagent brief for a stage (see skills/)
//   atlas query <question>   path | who-provides | uses | blast | why | cycles | entries | map  (--json for agents)
//   atlas flow <entry> [--to <thing>] [--via a,b] [--then e2,e3] [--max 12] [--tree] [--json] [--out file] [--force]
//                            walkthrough skeleton from the call graph -> work/flows/<id>.json
//
// Global: --atlas <dir> (default: cwd or its parents, or $ATLAS_DIR).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, die, have, listFiles, loadAtlas, parseArgs, readJSON, writeJSON } from "../lib/util.mjs";
import { analyzeGraph } from "../lib/analyze/graph.mjs";
import { writeSummary } from "../lib/analyze/summary.mjs";
import { generateModel } from "../lib/analyze/model.mjs";
import { check } from "../lib/check.mjs";
import { refresh } from "../lib/refresh.mjs";
import { buildSite } from "../lib/site.mjs";
import { query } from "../lib/query.mjs";
import { flow, writeFlow } from "../lib/flow.mjs";

const { pos, opts } = parseArgs(process.argv.slice(2));
const cmd = pos.shift();
if (opts.atlas) process.env.ATLAS_DIR = opts.atlas;

const commands = {
  init() {
    const target = pos[0] && path.resolve(pos[0]);
    if (!target || !fs.existsSync(path.join(target, ".git"))) die("usage: atlas init <target git checkout> [--out dir]");
    const out = path.resolve(opts.out ?? path.join(process.cwd(), "atlas-" + path.basename(target)));
    if (fs.existsSync(path.join(out, "atlas.json"))) die(`${out}/atlas.json exists`);
    let repoUrl = opts["repo-url"];
    if (!repoUrl) {
      const r = spawnSync("git", ["-C", target, "remote", "get-url", "origin"], { encoding: "utf8" });
      const u = r.stdout.trim();
      const m = u.match(/github\.com[:/](.+?)(\.git)?$/);
      repoUrl = m ? `https://github.com/${m[1]}` : "";
    }
    for (const d of ["facts", "content/pages", "content/walkthroughs", "content/model", "content/audits", "content/views", "content/agent-files", "content/evals", "work"]) fs.mkdirSync(path.join(out, d), { recursive: true });
    writeJSON(path.join(out, "atlas.json"), { name: opts.name ?? path.basename(target), target: path.relative(out, target) || ".", repoUrl, scope: { exclude: [] }, gitMonths: 12, reader: "a new engineer who must make a change within a week" });
    fs.writeFileSync(path.join(out, ".gitignore"), "build/\n");
    fs.writeFileSync(path.join(out, "work", "README.md"), "Scratch space for mapper/verifier notes (findings.jsonl etc). Not rendered.\n");
    console.log(`atlas: created ${out}\nnext: cd ${path.relative(process.cwd(), out) || "."} && atlas analyze`);
  },

  analyze() {
    const atlas = loadAtlas();
    const t0 = Date.now();
    const g = analyzeGraph(atlas);
    console.log(`graph: ${g.files} files, ${g.edges} import edges, ${g.modules} modules; adapters ${JSON.stringify(g.adapters)}`);
    const py = spawnSync("python3", ["-I", path.join(ROOT, "lib/analyze/git_signals.py"), atlas.target, atlas.facts(), String(atlas.config.gitMonths ?? 12)], { encoding: "utf8" });
    console.log(py.status === 0 ? `git: ${py.stdout.trim()}` : `git: FAILED ${py.stderr.slice(-400)}`);
    if (have("uv")) {
      const c = spawnSync("uv", ["run", "-q", "--with", "igraph", "--with", "leidenalg", "--with", "scikit-learn", "python", "-I", path.join(ROOT, "lib/analyze/cluster.py"), atlas.facts()], { encoding: "utf8" });
      console.log(c.status === 0 ? `clusters: ${c.stdout.trim()}` : `clusters: FAILED ${c.stderr.slice(-400)}`);
    } else console.log("clusters: skipped (uv not found)");
    writeSummary(atlas);
    const m = generateModel(atlas);
    console.log(`model: ${m.components} generated components, ${m.relations} relations -> content/model/components.generated.c4`);
    if (m.unmatched.length) console.log(`model: ${m.unmatched.length} files match no model.components rule (placed by module): ${m.unmatched.slice(0, 12).join(", ")}${m.unmatched.length > 12 ? ", …" : ""}`);
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Read facts/SUMMARY.md and facts/repo-map.md next.`);
  },

  check() {
    const atlas = loadAtlas();
    const r = check(atlas, { model: !opts["no-model"] });
    report(r);
    if (r.problems.length) process.exit(1);
  },

  refresh() {
    const atlas = loadAtlas();
    const r = refresh(atlas, pos[0] ?? "HEAD", { relink: !!opts.relink });
    console.log(`refresh ${r.from.slice(0, 8)} -> ${r.to.slice(0, 8)}: ${r.changedFiles} files changed; ${r.ok} claims unchanged, ${r.moved.length} only moved${r.relinked != null ? ` (${r.relinked} citations relinked)` : ""}, ${r.stale.length} stale, ${r.gone.length} cite deleted files`);
    for (const s of r.stale.slice(0, 40)) console.log(`  stale ${s.id}: ${s.claim.slice(0, 100)}  [${s.evidence.join(", ")}]`);
    if (r.stale.length > 40) console.log(`  … ${r.stale.length - 40} more in build/refresh.json`);
  },

  build() {
    const atlas = loadAtlas();
    const r = check(atlas, { model: !opts["no-model"] });
    report(r);
    if (r.problems.length && !opts.force) die(`${r.problems.length} problems; fix them or pass --force to build anyway`);
    const s = buildSite(atlas, { model: !opts["no-model"] });
    console.log(`site: ${s.out} (${s.pages} pages, ${s.walkthroughs} walkthroughs, ${s.views} views, viewer ${s.viewer ? "ok" : "absent"}, ${s.claims} claims)`);
  },

  status() {
    const atlas = loadAtlas();
    const has = (p) => fs.existsSync(p);
    const n = (d, e) => listFiles(d, e).length;
    const rows = [
      ["facts (atlas analyze)", has(atlas.facts("SUMMARY.md")) ? "yes" : "MISSING"],
      ["model (.c4 files)", n(atlas.content("model"), ".c4")],
      ["pages", n(atlas.content("pages"), ".md")],
      ["  wiki pages", n(atlas.content("pages", "wiki"), ".md")],
      ["walkthroughs", n(atlas.content("walkthroughs"), ".json")],
      ["views", n(atlas.content("views"), ".html")],
      ["audits", n(atlas.content("audits"), ".jsonl")],
      ["agent files", n(atlas.content("agent-files"))],
      ["evals", n(atlas.content("evals"), ".json")],
      ["built site", has(atlas.build("site", "index.html")) ? "yes" : "no"],
    ];
    for (const [k, v] of rows) console.log(`${k.padEnd(24)} ${v}`);
    console.log("\nPipeline: skills/codebase-atlas/SKILL.md lists the stages and what each one writes.");
  },

  query() {
    const atlas = loadAtlas();
    const sub = pos.shift();
    try {
      const r = query(atlas, sub, pos, opts);
      process.stdout.write((opts.json && r.json !== undefined ? JSON.stringify(r.json, null, 2) : r.text) + "\n");
    } catch (e) { die(e.message); }
  },

  flow() {
    const atlas = loadAtlas();
    if (!pos[0]) die("usage: atlas flow <entry point or declaration> [--to <thing>] [--via a,b] [--then e2,e3] [--max N] [--depth N] [--cross N | --no-cross] [--id ID] [--tree] [--json] [--out file] [--force]");
    try {
      const r = flow(atlas, pos[0], opts);
      if (opts.json) { process.stdout.write(JSON.stringify(r.walkthrough, null, 1) + "\n"); return; }
      console.log(r.text);
      console.log(`\nskeleton: ${path.relative(process.cwd(), writeFlow(atlas, r, opts))} (${r.walkthrough.steps.length} steps, ${r.boundaries.length} boundaries); write its text, then copy it to content/walkthroughs/${r.id}.json`);
    } catch (e) { die(e.message); }
  },

  brief() {
    const stage = pos[0];
    const f = path.join(ROOT, "skills", "codebase-atlas", "briefs", `${stage}.md`);
    if (!stage || !fs.existsSync(f)) die(`usage: atlas brief <${fs.readdirSync(path.join(ROOT, "skills/codebase-atlas/briefs")).map((x) => x.replace(/\.md$/, "")).join("|")}>`);
    let text = fs.readFileSync(f, "utf8").split("<codeatlas>").join(ROOT);
    try { const a = loadAtlas(); text = text.split("{{ATLAS}}").join(a.dir).split("{{TARGET}}").join(a.target).split("{{READER}}").join(a.config.reader ?? "a new engineer"); } catch {}
    process.stdout.write(text);
  },
};

function report(r) {
  const pages = Object.entries(r.stats);
  console.log(`check @ ${r.head.slice(0, 8)}: ${r.claims} claims across ${pages.length} pages/walkthroughs${r.model ? `; model ${r.model.items} items ${JSON.stringify(r.model.sources)}` : ""}`);
  const v = Object.entries(r.verdicts).filter(([, n]) => n);
  if (v.length) console.log(`audits: ${v.map(([k, n]) => `${n} ${k}`).join(", ")}`);
  const u = pages.reduce((a, [, s]) => a + s.unverified, 0);
  if (u) console.log(`UNVERIFIED markers: ${u}`);
  console.log(r.problems.length ? `${r.problems.length} problems:` : "no problems");
  for (const p of r.problems.slice(0, 60)) console.log("  " + p);
  if (r.problems.length > 60) console.log(`  … ${r.problems.length - 60} more`);
}

if (!commands[cmd]) {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 16).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(cmd ? 1 : 0);
}
commands[cmd]();
