#!/usr/bin/env node
// atlas: deterministic facts + grounded content + a static site, for one target repository.
//
//   atlas init <target-repo> [--out <atlas-dir>] [--name N] [--repo-url URL]
//   atlas analyze            facts/: inventory, import graph, repo map, git signals, clusters, SUMMARY.md,
//                            and content/model/components.generated.c4 (atlas.json model.componentsFrom: folders | units)
//   atlas check              mechanical gate over content/ -> build/claims.jsonl (exit 1 on problems),
//                            including the architecture rules in content/rules.md
//   atlas rules [--try "<rule>"]   evaluates content/rules.md (or one draft rule) and lists every violation
//   atlas refresh [rev]      which claims went stale at <rev> (default HEAD of the target); --relink
//   atlas build              build/site (static); runs check first
//   atlas status             what exists, what is missing, what to do next
//   atlas brief <stage>      prints the subagent brief for a stage (see skills/)
//   atlas query <question>   path | who-provides | uses | blast | why | cycles | entries | map | matrix  (--json for agents);
//                            the site's explore.html, matrix.html and ![cap](query:…) embeds ask the same questions
//   atlas reflexion          declared model vs actual dependencies: convergences, divergences, absences
//                            [--level container|component] [--class divergence] [--evidence N] [--json]
//   atlas diff [<base>..<head>]  what a change does to the architecture, with no agent: touched components,
//                            new and removed dependencies, blast radius, new cycles, rules and divergences,
//                            missing co-change partners -> facts/changes/<id>.json and build/changes/<id>.html
//                            [--id ID] [--json]
//   atlas flow <entry> [--to <thing>] [--via a,b] [--then e2,e3] [--max 12] [--tree] [--json] [--out file] [--force]
//                            walkthrough skeleton from the call graph -> work/flows/<id>.json
//
// Global: --atlas <dir> (default: cwd or its parents, or $ATLAS_DIR).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, die, have, listFiles, loadAtlas, parseArgs, readJSON, writeJSON } from "../lib/util.ts";
import type { check as Check } from "../lib/check.ts";
import { analyzeGraph } from "../lib/analyze/graph.ts";
import { writeSummary } from "../lib/analyze/summary.ts";
import { generateModel } from "../lib/analyze/model.ts";
import { check } from "../lib/check.ts";
import { refresh } from "../lib/refresh.ts";
import { buildSite } from "../lib/site.ts";
import { query } from "../lib/query.ts";
import { runRules, type RuleSection } from "../lib/rules.ts";
import { exportModel, reflexionText, writeReflexion } from "../lib/reflexion.ts";
import { flow, writeFlow } from "../lib/flow.ts";
import { diff, diffText } from "../lib/diff.ts";
import { standalonePage } from "../lib/diff-site.ts";

const { pos, opts } = parseArgs(process.argv.slice(2));
const cmd = pos.shift();
const str = (k: string) => opts[k] as string | undefined;
if (opts.atlas) process.env.ATLAS_DIR = str("atlas");

const commands: Record<string, () => void> = {
  init() {
    const target = pos[0] && path.resolve(pos[0]);
    if (!target || !fs.existsSync(path.join(target, ".git"))) die("usage: atlas init <target git checkout> [--out dir]");
    const out = path.resolve(str("out") ?? path.join(process.cwd(), "atlas-" + path.basename(target)));
    if (fs.existsSync(path.join(out, "atlas.json"))) die(`${out}/atlas.json exists`);
    let repoUrl = str("repo-url");
    if (!repoUrl) {
      const r = spawnSync("git", ["-C", target, "remote", "get-url", "origin"], { encoding: "utf8" });
      const u = r.stdout.trim();
      const m = u.match(/github\.com[:/](.+?)(\.git)?$/);
      repoUrl = m ? `https://github.com/${m[1]}` : "";
    }
    for (const d of ["facts", "content/pages", "content/walkthroughs", "content/model", "content/audits", "content/views", "content/agent-files", "content/evals", "work"]) fs.mkdirSync(path.join(out, d), { recursive: true });
    writeJSON(path.join(out, "atlas.json"), { name: str("name") ?? path.basename(target), target: path.relative(out, target) || ".", repoUrl, scope: { exclude: [] }, gitMonths: 12, reader: "a new engineer who must make a change within a week" });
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
    const u = m.units as Partial<{ note: string; services: number; entries: number; externals: number; relations: number; unattributed: number }> | null;
    if (u) console.log(u.note ? `model: componentsFrom "units": ${u.note}` : `model: units: ${u.services} service components, ${u.entries} entry elements, ${u.externals} external systems, ${u.relations} unit relations${u.unattributed ? ` (${u.unattributed} yields from shared code not drawn)` : ""}`);
    if (m.generatedContainers.length) console.log(`model: containers ${m.generatedContainers.join(", ")} are in atlas.json but not in the hand-owned .c4 files; declared them in components.generated.c4 (declare them in system.c4 to describe them)`);
    if (m.staleContainers.length) console.log(`model: containers ${m.staleContainers.join(", ")} are declared in the hand-owned .c4 files but not in atlas.json model.containers; no code maps to them`);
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
    const has = (p: string) => fs.existsSync(p);
    const n = (d: string, e?: string) => listFiles(d, e).length;
    const rows: [string, string | number][] = [
      ["facts (atlas analyze)", has(atlas.facts("SUMMARY.md")) ? "yes" : "MISSING"],
      ["model (.c4 files)", n(atlas.content("model"), ".c4")],
      ["pages", n(atlas.content("pages"), ".md")],
      ["  wiki pages", n(atlas.content("pages", "wiki"), ".md")],
      ["walkthroughs", n(atlas.content("walkthroughs"), ".json")],
      ["views", n(atlas.content("views"), ".html")],
      ["audits", n(atlas.content("audits"), ".jsonl")],
      ["agent files", n(atlas.content("agent-files"))],
      ["rules (rules.md)", has(atlas.content("rules.md")) ? "yes" : "no"],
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
    } catch (e) { die((e as Error).message); }
  },

  rules() {
    const atlas = loadAtlas();
    const file = atlas.content("rules.md");
    // --try "forbid: a -> b; edges: runtime" evaluates one draft rule block; `;` separates its lines.
    const only = opts.try ? [{ id: "try", line: 0, statement: "(draft)", reason: "(draft)", block: { lines: String(opts.try).split(/;|\n/).map((text) => ({ text, line: 0 })) } }] as RuleSection[] : undefined;
    if (!only && !fs.existsSync(file)) die(`no ${file}; write one (see \`atlas brief rules\`) or pass --try "<rule>"`);
    const r = runRules(atlas, only ? "" : fs.readFileSync(file, "utf8"), { only });
    if (opts.json) { process.stdout.write(JSON.stringify(r.rules, null, 2) + "\n"); return; }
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
    if (r.problems.length) process.exit(1);
  },

  reflexion() {
    const atlas = loadAtlas();
    try {
      const r = writeReflexion(atlas, exportModel(atlas));
      process.stdout.write((opts.json ? JSON.stringify(r, null, 2) : reflexionText(r, { level: str("level"), cls: str("class"), evidence: opts.evidence != null ? +opts.evidence : 5 })) + "\n");
    } catch (e) { die((e as Error).message); }
  },

  flow() {
    const atlas = loadAtlas();
    if (!pos[0]) die("usage: atlas flow <entry point or declaration> [--to <thing>] [--via a,b] [--then e2,e3] [--max N] [--depth N] [--cross N | --no-cross] [--id ID] [--tree] [--json] [--out file] [--force]");
    try {
      const r = flow(atlas, pos[0], opts);
      if (opts.json) { process.stdout.write(JSON.stringify(r.walkthrough, null, 1) + "\n"); return; }
      console.log(r.text);
      console.log(`\nskeleton: ${path.relative(process.cwd(), writeFlow(atlas, r, opts))} (${r.walkthrough.steps.length} steps, ${r.boundaries.length} boundaries); write its text, then copy it to content/walkthroughs/${r.id}.json`);
    } catch (e) { die((e as Error).message); }
  },

  diff() {
    const atlas = loadAtlas();
    let r;
    try { r = diff(atlas, pos[0] ?? "HEAD~1..HEAD", { id: str("id") }); } catch (e) { die((e as Error).message); }
    const page = atlas.build("changes", `${r.id}.html`);
    fs.mkdirSync(path.dirname(page), { recursive: true });
    fs.writeFileSync(page, standalonePage(atlas, r));
    if (opts.json) { process.stdout.write(JSON.stringify(r, null, 1) + "\n"); return; }
    console.log(diffText(r));
    console.log(`page: ${path.relative(process.cwd(), page)} (one file; \`atlas build\` also adds it to the site)`);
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

function report(r: ReturnType<typeof Check>) {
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
  if (rx.length && !opts.warnings) {
    const n: Record<string, number> = {};
    for (const w of rx) { const k = w.match(/^reflexion (\S+ \(\S+\))/)?.[1] ?? "other"; n[k] = (n[k] ?? 0) + 1; }
    console.log(`reflexion: ${Object.entries(n).map(([k, c]) => `${c} ${k}`).join(", ")}; \`atlas reflexion\` or --warnings lists them`);
  }
  for (const w of opts.warnings ? r.warnings : other.slice(0, 12)) console.log("warning: " + w);
  if (!opts.warnings && other.length > 12) console.log(`  … ${other.length - 12} more warnings (--warnings lists them)`);
  console.log(r.problems.length ? `${r.problems.length} problems:` : "no problems");
  for (const p of r.problems.slice(0, 60)) console.log("  " + p);
  if (r.problems.length > 60) console.log(`  … ${r.problems.length - 60} more`);
}

if (!cmd || !commands[cmd]) {
  console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1).join("\n").split(/\n(?!\/\/)/)[0].split("\n").map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(cmd ? 1 : 0);
}
commands[cmd]!();
