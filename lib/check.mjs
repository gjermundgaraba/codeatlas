// `atlas check`: the mechanical gate. Extracts every grounded claim from content, validates and
// hashes its evidence at the atlas commit, and writes build/claims.jsonl. Exit 1 on any problem.
//
// Sources checked:
//   content/pages/**/*.md          ⟦path#La-Lb⟧ and commit:<sha> citations, [[slug]] links, query: embeds
//   content/walkthroughs/*.json    each node's path/lines must exist and contain its `expect` strings
//   content/model/*.c4             via `likec4 validate` + export json: evidence on every item
//   content/audits/*.jsonl         every audit row must point at an existing claim
//   content/rules.md               architecture rules, evaluated over facts/ (see rules.mjs)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, hash16, listFiles, readJSON, readJSONL, revReader, trackedFiles, writeJSONL } from "./util.mjs";
import { citationGroups, parseDiagram, parsePage } from "./content.mjs";
import { checkRules } from "./rules.mjs";
import { checkQueryEmbeds } from "./explore.mjs";
import { writeReflexion } from "./reflexion.mjs";

export function check(atlas, { model = true } = {}) {
  const head = fs.readFileSync(atlas.facts("head.txt"), "utf8").trim();
  const lines = revReader(atlas.git, head);
  const tracked = new Set(trackedFiles(atlas.git));
  const commits = new Map();
  const hasCommit = (sha) => {
    if (!commits.has(sha)) {
      try { atlas.git("cat-file", "-e", `${sha}^{commit}`); commits.set(sha, true); } catch { commits.set(sha, false); }
    }
    return commits.get(sha);
  };
  const problems = [], warnings = [];
  const claims = [];
  const stats = {};

  const evidenceFor = (p, a, b, where) => {
    const ev = { path: p, start: a, end: b, ok: false };
    if (!tracked.has(p)) ev.error = "untracked path";
    else {
      const L = lines(p);
      if (!L) ev.error = "missing at atlas commit";
      else if (a < 1 || b < a || b > L.length) ev.error = `range outside 1-${L.length}`;
      else { ev.ok = true; ev.sha256 = hash16(L.slice(a - 1, b).join("\n")); }
    }
    if (!ev.ok) problems.push(`${where}: ${p}#L${a}-L${b} ${ev.error}`);
    return ev;
  };

  // --- Pages -----------------------------------------------------------------------------------
  const pages = listFiles(atlas.content("pages"), ".md").map((f) => parsePage(atlas, f));
  const slugs = new Set(pages.map((p) => p.slug));
  for (const page of pages) {
    const s = (stats[page.slug] = { claims: 0, cites: 0, bad: 0, unverified: 0, inferred: 0 });
    let n = 0;
    page.body.split("\n").forEach((line, li) => {
      if (/\bUNVERIFIED:/.test(line)) s.unverified++;
      if (/\bINFERRED:/.test(line)) s.inferred++;
      for (const m of line.matchAll(/!\[[^\]]*\]\(view:([^)\s]+)\)/g)) if (![".json", ".html"].some((x) => fs.existsSync(atlas.content("views", m[1] + x)))) problems.push(`${page.slug}:${li + 1 + page.bodyOffset}: view:${m[1]} has no content/views/${m[1]}.json or .html`);
      for (const m of line.matchAll(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g)) if (!slugs.has(m[1])) problems.push(`${page.slug}:${li + 1}: dangling [[${m[1]}]]`);
      for (const g of citationGroups(line)) {
        const evidence = g.items.map((m) => {
          let ev;
          if (m[4]) {
            ev = { commit: m[4], ok: hasCommit(m[4]) };
            if (!ev.ok) problems.push(`${page.slug}:${li + 1 + page.bodyOffset}: unknown commit ${m[4]}`);
          } else {
            s.cites++;
            ev = evidenceFor(m[1].trim(), +m[2], +(m[3] ?? m[2]), `${page.slug}:${li + 1 + page.bodyOffset}`);
          }
          if (!ev.ok) s.bad++;
          return ev;
        });
        claims.push({ id: `${page.slug}#${++n}`, key: hash16(page.slug + "\n" + g.claim), kind: "page", page: page.slug, line: li + 1 + page.bodyOffset, claim: g.claim, evidence });
        s.claims++;
      }
    });
    if (page.slug === "guide") {
      const pictures = (page.body.match(/!\[[^\]]*\]\((?:view|model):/g) ?? []).length;
      if (pictures < 3) problems.push(`guide: ${pictures} diagrams; embed at least 3 (view: or model:)`);
    }
    if (page.meta.requireCitations !== false && page.kind !== "note" && s.claims === 0) problems.push(`${page.slug}: no citations (set requireCitations: false in frontmatter for prose-only pages)`);
  }
  problems.push(...checkQueryEmbeds(atlas, pages));

  // --- Walkthroughs ----------------------------------------------------------------------------
  for (const f of listFiles(atlas.content("walkthroughs"), ".json")) {
    const slug = "walkthrough/" + path.basename(f, ".json");
    let spec;
    try { spec = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { problems.push(`${slug}: invalid JSON ${e.message}`); continue; }
    const nodes = (spec.steps ?? []).flatMap((s) => [s, ...(s.branches ?? [])]);
    const steps = spec.steps?.length ?? 0;
    if (steps < 3 || steps > 12) problems.push(`${slug}: ${steps} main steps (keep 5-12; branches do not count)`);
    const ids = new Set(nodes.map((n) => n.id));
    if (spec.default && !ids.has(spec.default)) problems.push(`${slug}: default ${spec.default} is not a node`);
    for (const q of spec.quiz ?? []) {
      if (q.node && !ids.has(q.node)) problems.push(`${slug}: quiz node ${q.node} is not a node`);
      if (!(q.answer >= 0 && q.answer < (q.options?.length ?? 0))) problems.push(`${slug}: quiz answer out of range: ${q.q}`);
    }
    nodes.forEach((node, i) => {
      const ranges = node.lines ?? [];
      if (!node.path || !ranges.length) { problems.push(`${slug}/${node.id}: needs path and lines`); return; }
      const evs = ranges.map(([a, b]) => evidenceFor(node.path, a, b ?? a, `${slug}/${node.id}`));
      const text = evs.filter((e) => e.ok).flatMap((e) => lines(node.path).slice(e.start - 1, e.end)).join("\n");
      for (const x of node.expect ?? []) if (evs.every((e) => e.ok) && !text.includes(x)) problems.push(`${slug}/${node.id}: expected ${JSON.stringify(x)} not in ${node.path} ${JSON.stringify(ranges)}`);
      if (!(node.expect ?? []).length) problems.push(`${slug}/${node.id}: add at least one expect string so the snippet is checked`);
      if (!node.label || !node.text) problems.push(`${slug}/${node.id}: write its label and text (a skeleton from \`atlas flow\` leaves them empty)`);
      if (node.boundary && !node.boundary.note) problems.push(`${slug}/${node.id}: a boundary needs a note saying how control gets across`);
      claims.push({ id: `${slug}#${node.id}`, key: hash16(slug + "\n" + node.id + "\n" + node.text), kind: "walkthrough", page: slug, line: i + 1, claim: node.text, evidence: evs });
    });
    stats[slug] = { claims: nodes.length, cites: nodes.length, bad: 0, unverified: 0, inferred: 0 };
  }

  // --- Diagrams (content/views/*.json) -------------------------------------------------------------
  for (const f of listFiles(atlas.content("views"), ".json")) {
    const dg = parseDiagram(f);
    const slug = `view/${dg.name}`;
    for (const e of dg.errors) problems.push(`${slug}: ${e}`);
    for (const r of dg.refs) {
      const ev = evidenceFor(r.path, r.start, r.end, `${slug} ${r.where}`);
      claims.push({ id: `${slug}#${r.where}`, key: hash16(`${slug}\n${r.where}\n${r.text}`), kind: "view", page: slug, line: 0, claim: r.text, evidence: [ev] });
    }
    stats[slug] = { claims: dg.refs.length, cites: dg.refs.length, bad: 0, unverified: 0, inferred: 0 };
  }

  // --- Change narrations (content/changes/*.json, see the change brief) ------------------------------
  for (const f of listFiles(atlas.content("changes"), ".json")) {
    const id = path.basename(f, ".json"), slug = `change/${id}`;
    const facts = readJSON(atlas.facts("changes", `${id}.json`), null);
    if (!facts) { problems.push(`${slug}: no facts/changes/${id}.json; run \`atlas diff <base>..<head> --id ${id}\` first`); continue; }
    let n;
    try { n = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { problems.push(`${slug}: invalid JSON ${e.message}`); continue; }
    const atHead = revReader(atlas.git, facts.head);
    const code = new Set(facts.files.filter((x) => /\.(m?[jt]sx?|py|go|rs|java|kt|rb|cs|swift)$/.test(x.path)).map((x) => x.path));
    const listed = (n.chapters ?? []).flatMap((c) => c.files ?? []);
    if (!n.intent) problems.push(`${slug}: needs an intent`);
    if (!((n.chapters ?? []).length >= 1 && n.chapters.length <= 5)) problems.push(`${slug}: ${(n.chapters ?? []).length} chapters (keep 1-5)`);
    for (const x of listed) if (!facts.files.some((y) => y.path === x)) problems.push(`${slug}: chapter file ${x} is not in the change`);
    for (const x of code) if (!listed.includes(x)) problems.push(`${slug}: changed file ${x} is in no chapter`);
    const texts = [["intent", n.intent], ...(n.chapters ?? []).map((c, i) => [`chapter ${i + 1}`, c.text]), ...(n.callouts ?? []).map((c, i) => [`callout ${i + 1}`, c.text])];
    let k = 0;
    for (const [where, text] of texts) {
      for (const g of citationGroups(String(text ?? ""))) {
        const evidence = g.items.map((m) => {
          if (m[4]) { const ok = hasCommit(m[4]); if (!ok) problems.push(`${slug} ${where}: unknown commit ${m[4]}`); return { commit: m[4], ok }; }
          const p = m[1].trim(), a = +m[2], b = +(m[3] ?? m[2]), L = atHead(p);
          const ev = { path: p, start: a, end: b, ok: !!L && a >= 1 && b >= a && b <= L.length, rev: facts.head };
          if (!ev.ok) problems.push(`${slug} ${where}: ${p}#L${a}-L${b} ${L ? `range outside 1-${L.length}` : "missing"} at ${facts.head.slice(0, 8)}`);
          else ev.sha256 = hash16(L.slice(a - 1, b).join("\n"));
          return ev;
        });
        claims.push({ id: `${slug}#${++k}`, key: hash16(`${slug}\n${g.claim}`), kind: "change", page: slug, line: 0, claim: g.claim, evidence });
      }
      if (where !== "intent" && text && !citationGroups(String(text)).length) problems.push(`${slug} ${where}: cite the lines at head that show it`);
    }
    stats[slug] = { claims: k, cites: k, bad: 0, unverified: 0, inferred: 0 };
  }

  // --- Model -----------------------------------------------------------------------------------
  let modelStats = null;
  const mdir = atlas.content("model");
  if (model && fs.existsSync(mdir) && listFiles(mdir, ".c4").length) {
    const bin = path.join(ROOT, "node_modules/.bin/likec4");
    const env = { ...process.env, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" };
    delete env.OPENAI_API_KEY;
    const v = spawnSync(bin, ["validate", mdir], { encoding: "utf8", env });
    if (v.status !== 0) problems.push(`model: likec4 validate failed:\n${(v.stdout + v.stderr).trim().split("\n").slice(-25).join("\n")}`);
    else {
      const out = atlas.build("likec4-model.json");
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const x = spawnSync(bin, ["export", "json", "-o", out, mdir], { encoding: "utf8", env });
      if (x.status !== 0) problems.push(`model: likec4 export json failed: ${(x.stderr || x.stdout).slice(-600)}`);
      else {
        const exported = readJSON(out);
        modelStats = checkModel(exported, atlas, tracked, lines, problems, warnings, claims);
        for (const page of pages) for (const m of page.body.matchAll(/!\[[^\]]*\]\(model:([^)\s]+)\)/g)) if (!exported.views?.[m[1]]) problems.push(`${page.slug}: model:${m[1]} is not a view in content/model`);
        if (fs.existsSync(atlas.facts("model-map.json"))) {
          const rx = writeReflexion(atlas, exported);
          warnings.push(...rx.warnings);
          problems.push(...rx.problems);
        }
      }
    }
  }

  const rules = checkRules(atlas, { evidenceFor, hasCommit, problems, claims });

  // --- Audits ----------------------------------------------------------------------------------
  const byKey = new Map(claims.map((c) => [c.key, c]));
  const byId = new Map(claims.map((c) => [c.id, c]));
  const norm = (t) => String(t ?? "").replace(/[`*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const byText = new Map(claims.map((c) => [`${c.page}\n${norm(c.claim)}`, c]));
  const verdicts = { confirmed: 0, partial: 0, wrong: 0, unsupported: 0 };
  for (const f of listFiles(atlas.content("audits"), ".jsonl")) {
    for (const row of readJSONL(f)) {
      // Match by key, then by the claim's text on its page, then by id (ids renumber when a page changes).
      const page = row.page ?? String(row.id ?? "").split("#")[0];
      const c = byKey.get(row.key) ?? (row.text ? byText.get(`${page}\n${norm(row.text)}`) : undefined) ?? (row.text ? undefined : byId.get(row.id));
      // A claim audited wrong and then fixed usually changes its text, so its row matches nothing: resolved.
      if (!c && row.verdict === "wrong" && row.fixed) { verdicts.wrong++; continue; }
      if (!c) { problems.push(`${path.basename(f)}: audit row ${row.id ?? row.key} matches no current claim (claim text changed? re-audit it)`); continue; }
      if (!(row.verdict in verdicts)) problems.push(`${path.basename(f)}: ${row.id}: verdict must be one of ${Object.keys(verdicts).join(", ")}`);
      else verdicts[row.verdict]++;
      c.audit = { verdict: row.verdict, note: row.note, by: row.by ?? path.basename(f, ".jsonl") };
      if (row.verdict === "wrong" && !row.fixed) problems.push(`${c.id}: audited wrong and not marked fixed: ${row.note ?? ""}`);
    }
  }

  writeJSONL(atlas.build("claims.jsonl"), claims.map((c) => ({ head, ...c })));
  return { head, claims: claims.length, problems, warnings, stats, model: modelStats, verdicts, rules };
}

const PATH_IN_EVIDENCE = /(?<![\w/.-])((?:[\w.-]+\/)+[\w.-]*\w|[\w-]+\.(?:md|json|toml|ya?ml|tf|lock|txt|cfg|ini|mod))(?::(\d+)(?:-(\d+))?)?/g;

function checkModel(model, atlas, tracked, lines, problems, warnings, claims) {
  const items = [
    ...Object.entries(model.elements ?? {}).map(([k, v]) => ["element", k, v]),
    ...Object.entries(model.relations ?? {}).map(([k, v]) => ["relation", k, v]),
    ...Object.entries(model.deployments?.elements ?? {}).filter(([, v]) => v.kind || v.metadata).map(([k, v]) => ["deployment", k, v]),
  ];
  const sources = {};
  let paths = 0;
  // A token is a path claim only when its first segment is a top-level entry of the repo, so npm
  // names (@scope/pkg) and prose fragments (server/platform) are not mistaken for missing files.
  const top = new Set([...tracked].map((t) => t.split("/")[0]));
  for (const [kind, key, item] of items) {
    const meta = item.metadata ?? {};
    const label = kind === "relation" ? `${item.source?.model ?? item.source} -> ${item.target?.model ?? item.target}` : key;
    const evidence = meta.evidence;
    if (!evidence) { problems.push(`model ${kind} ${label}: no evidence (see \`atlas brief model\`)`); continue; }
    // The starter's TODOs warn rather than fail, so a fresh atlas builds before the model stage runs.
    if (/^TODO/.test(evidence)) { warnings.push(`model ${kind} ${label}: evidence is still the starter's TODO (the model stage replaces it)`); continue; }
    const source = meta.source ?? "?";
    sources[source] = (sources[source] ?? 0) + 1;
    if (!["config", "static", "runtime", "docs", "inferred"].includes(source)) problems.push(`model ${kind} ${label}: source '${source}' is not config|static|runtime|docs|inferred`);
    if (source === "inferred" && !(item.tags ?? []).includes("inferred") && item.kind !== "inferred") problems.push(`model ${kind} ${label}: source inferred but not tagged #inferred`);
    const evs = [];
    for (const m of String(evidence).matchAll(PATH_IN_EVIDENCE)) {
      const p = m[1].replace(/\.$/, "");
      const before = evidence[m.index - 1];
      if (!top.has(p.split("/")[0]) || before === "@") continue;
      if (!tracked.has(p) && ![...tracked].some((t) => t.startsWith(p + "/"))) {
        problems.push(`model ${kind} ${label}: cites missing ${p}`);
        continue;
      }
      paths++;
      if (m[2] && tracked.has(p)) {
        const L = lines(p), a = +m[2], b = +(m[3] ?? m[2]);
        if (!L || b > L.length) problems.push(`model ${kind} ${label}: ${p}:${a} past end of file`);
        else evs.push({ path: p, start: a, end: b, ok: true, sha256: hash16(L.slice(a - 1, b).join("\n")) });
      }
    }
    claims.push({ id: `model/${kind}/${label}`, key: hash16(`model\n${kind}\n${label}`), kind: "model", page: "model", claim: `${item.title ?? label}${item.description ? ": " + (item.description.txt ?? item.description) : ""}`, source, evidenceText: evidence, evidence: evs });
  }
  // View budget: a structural view past ~20 boxes or ~30 arrows is unreadable at page width.
  for (const v of Object.values(model.views ?? {})) {
    if (!v.sourcePath) continue;
    const n = (v.nodes ?? []).length, e = (v.edges ?? []).length;
    if (n > VIEW_BUDGET.nodes || e > VIEW_BUDGET.edges) problems.push(`model view ${v.id}: ${n} elements and ${e} relations; keep a view to ${VIEW_BUDGET.nodes} elements and ${VIEW_BUDGET.edges} relations (split it by area, exclude #weak relations and shared utility components, or show the whole picture on the dependency matrix)`);
  }
  return { items: items.length, sources, paths };
}

export const VIEW_BUDGET = { nodes: 20, edges: 30 };
