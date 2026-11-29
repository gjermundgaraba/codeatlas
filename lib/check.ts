// `atlas check`: the mechanical gate. Extracts every grounded claim from content, validates and
// hashes its evidence at the atlas commit, and writes build/claims.jsonl. Exit 1 on any problem.
//
// Sources checked:
//   content/pages/**/*.md          ⟦path#La-Lb⟧ and commit:<sha> citations, [[slug]] links, query: embeds
//   content/walkthroughs/*.json    each node's path/lines must exist and contain its `expect` strings
//   content/model/*.c4             via `likec4 validate` + export json: evidence on every item
//   content/audits/*.jsonl         every audit row must point at an existing claim
//   content/rules.md               architecture rules, evaluated over facts/ (see rules.ts)
import path from "node:path";
import * as Effect from "effect/Effect";
import { exists, listFiles, makeDirectory, readJSON, readJSONL, readText, renderUntilLinesLoaded, revReader, run, trackedFiles, writeJSONL, type Atlas, type Io, type Lines } from "./io.ts";
import { ROOT, hash16, overBudget } from "./util.ts";
import { citationGroups, loadDiagrams, loadPages } from "./content.ts";
import { checkRules } from "./rules.ts";
import { checkQueryEmbeds } from "./explore.ts";
import { loadFacts } from "./query.ts";
import { writeReflexion } from "./reflexion.ts";

export type Evidence =
  | { path: string; start: number; end: number; ok: boolean; sha256?: string; error?: string }
  | { commit: string; ok: boolean; path?: undefined };
export interface Claim {
  id: string; key: string; kind: "page" | "walkthrough" | "view" | "model"; page: string; line?: number; claim: string;
  evidence: Evidence[]; source?: string; evidenceText?: string; head?: string;
  audit?: { verdict: string; note?: string; by: string; fixed?: boolean };
}
export type CheckResult = Effect.Success<ReturnType<typeof check>>;
export const check = (atlas: Atlas, { model = true } = {}) => Effect.gen(function* () {
  const head = (yield* readText(atlas.facts("head.txt"))).trim();
  const lines = revReader(atlas.git, head);
  const tracked = new Set(yield* trackedFiles(atlas.git));
  const commits = new Map<string, boolean>();
  const hasCommit = (sha: string) =>
    commits.has(sha) ? Effect.succeed(commits.get(sha)!) : atlas.git("cat-file", "-e", `${sha}^{commit}`).pipe(
      Effect.as(true), Effect.orElseSucceed(() => false), Effect.tap((ok) => Effect.sync(() => commits.set(sha, ok))));
  const problems: string[] = [], warnings: string[] = [];
  const claims: Claim[] = [];
  const stats: Record<string, { claims: number; cites: number; bad: number; unverified: number; inferred: number }> = {};

  const evidenceFor = (p: string, a: number, b: number, where: string, read: Lines = lines) => Effect.gen(function* () {
    const ev: Extract<Evidence, { start: number }> = { path: p, start: a, end: b, ok: false };
    if (read === lines && !tracked.has(p)) ev.error = "untracked path";
    else {
      const L = yield* read(p);
      if (!L) ev.error = "missing at atlas commit";
      else if (a < 1 || b < a || b > L.length) ev.error = `range outside 1-${L.length}`;
      else { ev.ok = true; ev.sha256 = hash16(L.slice(a - 1, b).join("\n")); }
    }
    if (!ev.ok) problems.push(`${where}: ${p}#L${a}-L${b} ${ev.error}`);
    return ev;
  });
  const citations = (items: RegExpExecArray[], where: string, read: Lines = lines): Io<Evidence[]> => Effect.forEach(items, (m) => m[4]
    ? Effect.map(hasCommit(m[4]), (ok): Evidence => { if (!ok) problems.push(`${where}: unknown commit ${m[4]}`); return { commit: m[4]!, ok }; })
    : evidenceFor(m[1].trim(), +m[2], +(m[3] ?? m[2]), where, read));

  // --- Pages -----------------------------------------------------------------------------------
  const pages = yield* loadPages(atlas);
  const views = new Set((yield* listFiles(atlas.content("views"))).map((f) => path.basename(f)));
  const slugs = new Set(pages.map((p) => p.slug));
  for (const page of pages) {
    const s = (stats[page.slug] = { claims: 0, cites: 0, bad: 0, unverified: 0, inferred: 0 });
    let n = 0;
    for (const [li, line] of page.body.split("\n").entries()) {
      if (/\bUNVERIFIED:/.test(line)) s.unverified++;
      if (/\bINFERRED:/.test(line)) s.inferred++;
      for (const m of line.matchAll(/!\[[^\]]*\]\(view:([^)\s]+)\)/g)) if (![".json", ".html"].some((x) => views.has(m[1] + x))) problems.push(`${page.slug}:${li + 1 + page.bodyOffset}: view:${m[1]} has no content/views/${m[1]}.json or .html`);
      for (const m of line.matchAll(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g)) if (!slugs.has(m[1])) problems.push(`${page.slug}:${li + 1}: dangling [[${m[1]}]]`);
      for (const g of citationGroups(line)) {
        const evidence = yield* citations(g.items, `${page.slug}:${li + 1 + page.bodyOffset}`);
        s.cites += evidence.filter((e) => e.path).length;
        s.bad += evidence.filter((e) => !e.ok).length;
        claims.push({ id: `${page.slug}#${++n}`, key: hash16(page.slug + "\n" + g.claim), kind: "page", page: page.slug, line: li + 1 + page.bodyOffset, claim: g.claim, evidence });
        s.claims++;
      }
    }
    if (page.slug === "guide") {
      const pictures = (page.body.match(/!\[[^\]]*\]\((?:view|model):/g) ?? []).length;
      if (pictures < 3) problems.push(`guide: ${pictures} diagrams; embed at least 3 (view: or model:)`);
    }
    if (page.meta.requireCitations !== false && page.kind !== "note" && s.claims === 0) problems.push(`${page.slug}: no citations (set requireCitations: false in frontmatter for prose-only pages)`);
  }
  if (pages.some((p) => p.body.includes("](query:"))) problems.push(...checkQueryEmbeds(yield* loadFacts(atlas), pages));

  // --- Walkthroughs ----------------------------------------------------------------------------
  for (const f of yield* listFiles(atlas.content("walkthroughs"), ".json")) {
    const slug = "walkthrough/" + path.basename(f, ".json");
    const raw = yield* readText(f);
    let spec;
    try { spec = JSON.parse(raw); } catch (e) { problems.push(`${slug}: invalid JSON ${(e as Error).message}`); continue; }
    const nodes: any[] = (spec.steps ?? []).flatMap((s: any) => [s, ...(s.branches ?? [])]);
    const steps = spec.steps?.length ?? 0;
    if (steps < 3 || steps > 12) problems.push(`${slug}: ${steps} main steps (keep 5-12; branches do not count)`);
    const ids = new Set(nodes.map((n) => n.id));
    if (spec.default && !ids.has(spec.default)) problems.push(`${slug}: default ${spec.default} is not a node`);
    for (const q of spec.quiz ?? []) {
      if (q.node && !ids.has(q.node)) problems.push(`${slug}: quiz node ${q.node} is not a node`);
      if (!(q.answer >= 0 && q.answer < (q.options?.length ?? 0))) problems.push(`${slug}: quiz answer out of range: ${q.q}`);
    }
    for (const [i, node] of nodes.entries()) {
      const ranges: [number, number?][] = node.lines ?? [];
      if (!node.path || !ranges.length) { problems.push(`${slug}/${node.id}: needs path and lines`); continue; }
      const evs = yield* Effect.forEach(ranges, ([a, b]) => evidenceFor(node.path, a, b ?? a, `${slug}/${node.id}`));
      const L = (yield* lines(node.path)) ?? [];
      const text = evs.filter((e) => e.ok).flatMap((e) => L.slice(e.start - 1, e.end)).join("\n");
      for (const x of node.expect ?? []) if (evs.every((e) => e.ok) && !text.includes(x)) problems.push(`${slug}/${node.id}: expected ${JSON.stringify(x)} not in ${node.path} ${JSON.stringify(ranges)}`);
      if (!(node.expect ?? []).length) problems.push(`${slug}/${node.id}: add at least one expect string so the snippet is checked`);
      if (!node.label || !node.text) problems.push(`${slug}/${node.id}: write its label and text (a skeleton from \`atlas flow\` leaves them empty)`);
      if (node.boundary && !node.boundary.note) problems.push(`${slug}/${node.id}: a boundary needs a note saying how control gets across`);
      claims.push({ id: `${slug}#${node.id}`, key: hash16(slug + "\n" + node.id + "\n" + node.text), kind: "walkthrough", page: slug, line: i + 1, claim: node.text, evidence: evs });
    }
    stats[slug] = { claims: nodes.length, cites: nodes.length, bad: 0, unverified: 0, inferred: 0 };
  }

  // --- Diagrams (content/views/*.json) -------------------------------------------------------------
  for (const dg of yield* loadDiagrams(atlas)) {
    const slug = `view/${dg.name}`;
    for (const e of dg.errors) problems.push(`${slug}: ${e}`);
    for (const r of dg.refs) {
      const ev = yield* evidenceFor(r.path, r.start, r.end, `${slug} ${r.where}`);
      claims.push({ id: `${slug}#${r.where}`, key: hash16(`${slug}\n${r.where}\n${r.text}`), kind: "view", page: slug, line: 0, claim: r.text, evidence: [ev] });
    }
    stats[slug] = { claims: dg.refs.length, cites: dg.refs.length, bad: 0, unverified: 0, inferred: 0 };
  }

  for (const f of yield* listFiles(atlas.content("changes"), ".json")) {
    const id = path.basename(f, ".json"), slug = `change/${id}`;
    const facts = yield* readJSON(atlas.facts("changes", `${id}.json`), null);
    if (!facts) { problems.push(`${slug}: no facts/changes/${id}.json; run \`atlas diff <base>..<head> --id ${id}\` first`); continue; }
    const raw = yield* readText(f);
    let n;
    try { n = JSON.parse(raw); } catch (e) { problems.push(`${slug}: invalid JSON ${(e as Error).message}`); continue; }
    const atHead = revReader(atlas.git, facts.head);
    for (const x of (n.chapters ?? []).flatMap((c: any) => c.files ?? [])) if (!facts.files.some((y: { path: string }) => y.path === x)) problems.push(`${slug}: chapter file ${x} is not in the change`);
    const texts: [string, unknown][] = [["intent", n.intent], ...(n.chapters ?? []).map((c: any, i: number) => [`chapter ${i + 1}`, c.text]), ...(n.callouts ?? []).map((c: any, i: number) => [`callout ${i + 1}`, c.text])];
    for (const [where, text] of texts) for (const g of citationGroups(String(text ?? ""))) for (const m of g.items) {
      if (m[4]) { if (!(yield* hasCommit(m[4]))) problems.push(`${slug} ${where}: unknown commit ${m[4]}`); }
      else yield* evidenceFor(m[1].trim(), +m[2], +(m[3] ?? m[2]), `${slug} ${where} at ${facts.head.slice(0, 8)}`, atHead);
    }
  }

  // --- Model -----------------------------------------------------------------------------------
  let modelStats = null;
  const mdir = atlas.content("model");
  if (model && (yield* listFiles(mdir, ".c4")).length) {
    const bin = path.join(ROOT, "node_modules/.bin/likec4");
    const env = { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: "" };
    const v = yield* run(bin, ["validate", mdir], { env });
    if (v.code !== 0) problems.push(`model: likec4 validate failed:\n${(v.stdout + v.stderr).trim().split("\n").slice(-25).join("\n")}`);
    else {
      const out = atlas.build("likec4-model.json");
      yield* makeDirectory(path.dirname(out));
      const x = yield* run(bin, ["export", "json", "-o", out, mdir], { env });
      if (x.code !== 0) problems.push(`model: likec4 export json failed: ${(x.stderr || x.stdout).slice(-600)}`);
      else {
        const exported = yield* readJSON(out);
        const m = yield* renderUntilLinesLoaded(lines, (read) => { const found = { problems: [] as string[], warnings: [] as string[], claims: [] as Claim[] }; return { ...found, stats: checkModel(exported, tracked, read, found.problems, found.warnings, found.claims) }; });
        problems.push(...m.problems); warnings.push(...m.warnings); claims.push(...m.claims);
        modelStats = m.stats;
        for (const page of pages) for (const m of page.body.matchAll(/!\[[^\]]*\]\(model:([^)\s]+)\)/g)) if (!exported.views?.[m[1]]) problems.push(`${page.slug}: model:${m[1]} is not a view in content/model`);
        if (yield* exists(atlas.facts("model-map.json"))) {
          const rx = yield* writeReflexion(atlas, exported);
          warnings.push(...rx.warnings);
          problems.push(...rx.problems);
        }
      }
    }
  }

  const rules = yield* checkRules(atlas, head, { citations, problems, claims });

  // --- Audits ----------------------------------------------------------------------------------
  const byKey = new Map(claims.map((c) => [c.key, c]));
  const byId = new Map(claims.map((c) => [c.id, c]));
  const norm = (t: unknown) => String(t ?? "").replace(/[`*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const byText = new Map(claims.map((c) => [`${c.page}\n${norm(c.claim)}`, c]));
  const verdicts: Record<string, number> = { confirmed: 0, partial: 0, wrong: 0, unsupported: 0 };
  for (const f of yield* listFiles(atlas.content("audits"), ".jsonl")) {
    for (const row of yield* readJSONL(f)) {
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

  yield* writeJSONL(atlas.build("claims.jsonl"), claims.map((c) => ({ head, ...c })));
  return { head, claims: claims.length, problems, warnings, stats, model: modelStats, verdicts, rules };
});

const PATH_IN_EVIDENCE = /(?<![\w/.-])((?:[\w.-]+\/)+[\w.-]*\w|[\w-]+\.(?:md|json|toml|ya?ml|tf|lock|txt|cfg|ini|mod))(?::(\d+)(?:-(\d+))?)?/g;

function checkModel(model: any, tracked: Set<string>, lines: (p: string) => string[] | null, problems: string[], warnings: string[], claims: Claim[]) {
  const items: [string, string, any][] = [
    ...Object.entries<any>(model.elements ?? {}).map(([k, v]): [string, string, any] => ["element", k, v]),
    ...Object.entries<any>(model.relations ?? {}).map(([k, v]): [string, string, any] => ["relation", k, v]),
    ...Object.entries<any>(model.deployments?.elements ?? {}).filter(([, v]) => v.kind || v.metadata).map(([k, v]): [string, string, any] => ["deployment", k, v]),
  ];
  const sources: Record<string, number> = {};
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
    const evs: Evidence[] = [];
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
  for (const v of Object.values<any>(model.views ?? {})) {
    if (!v.sourcePath) continue;
    const over = overBudget(v._type, (v.nodes ?? []).length, (v.edges ?? []).length);
    if (over) problems.push(`model view ${v.id}: ${over} (split it by area, exclude #weak relations and shared utility components, or show the whole picture on the dependency matrix)`);
  }
  return { items: items.length, sources, paths };
}
