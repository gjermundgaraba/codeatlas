import path from "node:path";
import * as Effect from "effect/Effect";
import { loadFacts, exists, likec4, listFiles, readJSON, readJSONL, readText, remove, trackedFiles, writeJSON, writeJSONL, type Atlas, type Io, type Lines } from "./io.ts";
import { hash16, overBudget } from "./util.ts";
import { CHARTS, EMBED_RE, VERDICTS, citationGroups, loadDiagrams, loadPages, markdownLines, pageEmbeds, type Claim, type Evidence, type ParsedDiagram } from "./content.ts";
import { callTargets, findScopes, scopeChain, type Calls } from "./facts.ts";
import { parseRules, ruleFacts, runRules } from "./rules.ts";
import { checkQueryEmbeds } from "./query.ts";
import { exportModel, writeReflexion, type Reflexion } from "./reflexion.ts";

export type CheckResult = Effect.Success<ReturnType<typeof check>>;
export const check = (atlas: Atlas, { model = true } = {}) => Effect.gen(function* () {
  const head = (yield* readText(atlas.facts("head.txt"))).trim();
  const lines = atlas.at(head);
  const facts = yield* Effect.cached(loadFacts(atlas));
  const tracked = new Set(yield* trackedFiles(atlas.git));
  const commits = new Map<string, boolean>();
  const hasCommit = (sha: string) =>
    commits.has(sha) ? Effect.succeed(commits.get(sha)!) : atlas.git("cat-file", "-e", `${sha}^{commit}`).pipe(
      Effect.as(true), Effect.orElseSucceed(() => false), Effect.tap((ok) => Effect.sync(() => commits.set(sha, ok))));
  const problems: string[] = [], warnings: string[] = [];
  let reflexionWarnings: Reflexion["warnings"] = [];
  const claims: Claim[] = [];
  let unverified = 0;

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

  const pages = yield* loadPages(atlas);
  const views = new Set((yield* listFiles(atlas.content("views"))).map((f) => path.basename(f)));
  const slugs = new Set(pages.map((p) => p.slug));
  const walkthroughs = yield* listFiles(atlas.content("walkthroughs"), ".json");
  const walkthroughIds = new Set(walkthroughs.map((f) => path.basename(f, ".json")));
  const evals = new Set((yield* listFiles(atlas.content("evals"), ".json")).map((f) => path.basename(f, ".json")));
  const agentFiles = new Set((yield* listFiles(atlas.content("agent-files"))).map((f) => path.relative(atlas.content("agent-files"), f)));
  const embedMissing: Record<string, (arg: string) => string | null> = {
    view: (a) => [".json", ".html"].some((x) => views.has(a + x)) ? null : `has no content/views/${a}.json or .html`,
    walkthrough: (a) => walkthroughIds.has(a) ? null : `has no content/walkthroughs/${a}.json`,
    chart: (a) => (CHARTS as readonly string[]).includes(a) ? null : `is not a chart; use ${CHARTS.join(", ")}`,
    eval: (a) => evals.has(a) ? null : `has no content/evals/${a}.json`,
    agentfile: (a) => agentFiles.has(a) ? null : `has no content/agent-files/${a}`,
  };
  const proseClaims = (slug: string, file: string, text: string, offset: number) => Effect.gen(function* () {
    let n = 0;
    for (const [li, { line, prose }] of markdownLines(text).entries()) {
      if (!prose) continue;
      const at = `${file}:${li + 1 + offset}`;
      if (/\bUNVERIFIED:/.test(line)) unverified++;
      for (const [, , kind, arg] of line.matchAll(EMBED_RE)) {
        const missing = embedMissing[kind]?.(arg);
        if (missing) problems.push(`${at}: ${kind}:${arg} ${missing}`);
      }
      for (const m of line.matchAll(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g)) if (!slugs.has(m[1])) problems.push(`${at}: dangling [[${m[1]}]]`);
      for (const g of citationGroups(line)) {
        const evidence = yield* citations(g.items, at);
        claims.push({ id: `${slug}#${++n}`, key: hash16(slug + "\n" + g.claim), kind: "page", page: slug, line: li + 1 + offset, claim: g.claim, evidence });
      }
    }
    return n;
  });
  for (const page of pages) {
    const n = yield* proseClaims(page.slug, page.slug, page.body, page.bodyOffset);
    if (page.slug === "guide") {
      const pictures = pageEmbeds(page.body).filter((e) => ["view", "model", "walkthrough"].includes(e.kind)).length;
      if (pictures < 3) problems.push(`guide: ${pictures} diagrams; embed at least 3 (view:, model: or walkthrough:)`);
    }
    if (page.meta.requireCitations !== false && page.kind !== "note" && n === 0) problems.push(`${page.slug}: no citations (set requireCitations: false in frontmatter for prose-only pages)`);
  }
  if (pages.some((p) => pageEmbeds(p.body).some((e) => e.kind === "query"))) problems.push(...checkQueryEmbeds(yield* facts, pages));

  for (const f of walkthroughs) {
    const slug = "walkthrough/" + path.basename(f, ".json");
    const raw = yield* readText(f);
    let spec;
    try { spec = JSON.parse(raw); } catch (e) { problems.push(`${slug}: invalid JSON ${(e as Error).message}`); continue; }
    const nodes: any[] = (spec.steps ?? []).flatMap((s: any) => [s, ...(s.branches ?? [])]);
    const steps = spec.steps?.length ?? 0;
    if (steps < 3 || steps > 12) problems.push(`${slug}: ${steps} main steps (3-12; branches do not count)`);
    for (const s of spec.steps ?? []) if (!s.from || !s.to) problems.push(`${slug}/${s.id}: name its from and to, the parts of the system its arrow in the diagram joins`);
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
  }

  const diagrams = yield* loadDiagrams(atlas);
  const calls: Calls | null = yield* readJSON(atlas.facts("calls.json"), null);
  const called = calls ? calls.sites.flatMap((s) => callTargets(calls.impls, s)) : [];
  for (const dg of diagrams) {
    const slug = `view/${dg.name}`;
    for (const e of dg.errors) problems.push(`${slug}: ${e}`);
    if (calls && dg.spec) problems.push(...missedTargets(calls, called, dg.spec).map((m) => `${slug} ${m}`));
    for (const r of dg.refs) {
      const ev = yield* evidenceFor(r.path, r.start, r.end, `${slug} ${r.where}`);
      claims.push({ id: `${slug}#${r.where}`, key: hash16(`${slug}\n${r.where}\n${r.text}`), kind: "view", page: slug, line: 0, claim: r.text, evidence: [ev] });
    }
  }

  for (const f of yield* listFiles(atlas.content("changes"), ".json")) {
    const id = path.basename(f, ".json"), slug = `change/${id}`;
    const facts = yield* readJSON(atlas.facts("changes", `${id}.json`), null);
    if (!facts) { problems.push(`${slug}: no facts/changes/${id}.json; run \`atlas diff <base>..<head> --id ${id}\` first`); continue; }
    const raw = yield* readText(f);
    let n;
    try { n = JSON.parse(raw); } catch (e) { problems.push(`${slug}: invalid JSON ${(e as Error).message}`); continue; }
    const atHead = atlas.at(facts.head);
    for (const x of (n.chapters ?? []).flatMap((c: any) => c.files ?? [])) if (!facts.files.some((y: { path: string }) => y.path === x)) problems.push(`${slug}: chapter file ${x} is not in the change`);
    const texts: [string, unknown][] = [["intent", n.intent], ...(n.chapters ?? []).map((c: any, i: number) => [`chapter ${i + 1}`, c.text]), ...(n.callouts ?? []).map((c: any, i: number) => [`callout ${i + 1}`, c.text])];
    for (const [where, text] of texts) for (const g of citationGroups(String(text ?? ""))) yield* citations(g.items, `${slug} ${where} at ${facts.head.slice(0, 8)}`, atHead);
  }

  const checkModel = (model: any) => Effect.gen(function* () {
    const items: [string, string, any][] = [
      ...Object.entries<any>(model.elements ?? {}).map(([k, v]): [string, string, any] => ["element", k, v]),
      ...Object.entries<any>(model.relations ?? {}).map(([k, v]): [string, string, any] => ["relation", k, v]),
      ...Object.entries<any>(model.deployments?.elements ?? {}).filter(([, v]) => v.kind || v.metadata).map(([k, v]): [string, string, any] => ["deployment", k, v]),
    ];
    const sources: Record<string, number> = {};
    const top = new Set([...tracked].map((t) => t.split("/")[0]));
    for (const [kind, key, item] of items) {
      const meta = item.metadata ?? {};
      const label = kind === "relation" ? `${item.source?.model ?? item.source} -> ${item.target?.model ?? item.target}` : key;
      const evidence = meta.evidence;
      if (!evidence) { problems.push(`model ${kind} ${label}: no evidence (see \`atlas brief model\`)`); continue; }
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
        if (m[2] && tracked.has(p)) {
          evs.push(yield* evidenceFor(p, +m[2], +(m[3] ?? m[2]), `model ${kind} ${label}`));
        }
      }
      claims.push({ id: `model/${kind}/${label}`, key: hash16(`model\n${kind}\n${label}`), kind: "model", page: "model", claim: `${item.title ?? label}${item.description ? ": " + (item.description.txt ?? item.description) : ""}`, source, evidenceText: evidence, evidence: evs });
    }
    for (const v of Object.values<any>(model.views ?? {})) {
      if (!v.sourcePath) continue;
      const over = overBudget(v._type, (v.nodes ?? []).length, (v.edges ?? []).length);
      if (over) problems.push(`model view ${v.id}: ${over}, counting the parent boxes LikeC4 draws around included elements (split it by area, exclude #weak relations and shared utility components, or show the whole picture on the dependency matrix)`);
      for (const e of v.edges ?? []) {
        if (e.label !== "[...]") continue;
        const titles = [...new Set<string>(e.relations.map((id: string) => model.relations[id].title).filter(Boolean))];
        problems.push(`model view ${v.id}: edge ${e.source} -> ${e.target} merges ${e.relations.length} relations (${titles.slice(0, 3).map((t) => `'${t}'`).join(", ")}${titles.length > 3 ? ", …" : ""}) and reads [...]; say what they carry in one title in the view: include ${e.source} -> ${e.target} with { title '…' }`);
      }
    }
    return { items: items.length, sources };
  });

  let modelStats = null;
  const mdir = atlas.content("model");
  if (model && (yield* listFiles(mdir, ".c4")).length) {
    const v = yield* likec4(["validate", mdir]);
    if (v.code !== 0) problems.push(`model: likec4 validate failed:\n${(v.stdout + v.stderr).trim().split("\n").slice(-25).join("\n")}`);
    else {
      const exported = yield* exportModel(atlas).pipe(Effect.catchTag("AtlasError", (e) => Effect.sync(() => { problems.push(`model: ${e.message}`); return null; })));
      if (exported) {
        modelStats = yield* checkModel(exported);
        for (const page of pages) for (const e of pageEmbeds(page.body)) if (e.kind === "model" && !exported.views?.[e.arg]) problems.push(`${page.slug}: model:${e.arg} is not a view in content/model`);
        const rx = yield* writeReflexion(atlas, exported, yield* facts);
        reflexionWarnings = rx.warnings;
        problems.push(...rx.problems);
      }
    }
  }

  let rules = null;
  if (yield* exists(atlas.content("rules.md"))) {
    const text = yield* readText(atlas.content("rules.md"));
    yield* proseClaims("invariants", "rules.md", text, 0);
    const loaded = yield* facts;
    const r = runRules(ruleFacts(loaded), loaded.head, parseRules(text));
    problems.push(...r.problems);
    yield* writeJSON(atlas.build("rules.json"), r);
    rules = r.summary;
  } else yield* remove(atlas.build("rules.json"));

  const byKey = new Map(claims.map((c) => [c.key, c]));
  const byId = new Map(claims.map((c) => [c.id, c]));
  const norm = (t: unknown) => String(t ?? "").replace(/[`*_]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const byText = new Map(claims.map((c) => [`${c.page}\n${norm(c.claim)}`, c]));
  const verdicts: Record<string, number> = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
  for (const f of yield* listFiles(atlas.content("audits"), ".jsonl")) {
    for (const row of yield* readJSONL(f)) {
      const page = row.page ?? String(row.id ?? "").split("#")[0];
      const c = byKey.get(row.key) ?? (row.text ? byText.get(`${page}\n${norm(row.text)}`) : undefined) ?? (row.text ? undefined : byId.get(row.id));
      if (!c) { if (!row.fixed) problems.push(`${path.basename(f)}: audit row ${row.id ?? row.key} matches no current claim (claim text changed? re-audit it)`); continue; }
      if (!(row.verdict in verdicts)) { problems.push(`${path.basename(f)}: ${row.id}: verdict must be one of ${Object.keys(verdicts).join(", ")}`); continue; }
      verdicts[row.verdict]++;
      c.audit = { verdict: row.verdict, note: row.note, by: row.by ?? path.basename(f, ".jsonl"), fixed: row.fixed };
      if (row.verdict === "wrong" && !row.fixed) problems.push(`${c.id}: audited wrong and not marked fixed: ${row.note ?? ""}`);
    }
  }

  yield* writeJSONL(atlas.build("claims.jsonl"), claims.map((c) => ({ head, ...c })));
  return { head, claims: claims.length, sources: pages.length + walkthroughs.length + diagrams.length, unverified, problems, warnings, reflexionWarnings, model: modelStats, verdicts, rules };
});

function missedTargets(calls: Calls, called: string[], spec: ParsedDiagram): string[] {
  const reaches = (id: string, hits: Set<string>) => hits.has(id) || scopeChain(calls.scopes, id).some((p) => hits.has(p));
  return spec.edges.flatMap((e, i) => {
    if (!e.ref || e.dashed) return [];
    const r = e.ref, label = spec.nodes.find((n) => n.id === e.to)?.label ?? "";
    const hits = new Set(findScopes(calls, label));
    const inRange = calls.sites.filter((s) => s.file === r.path && s.line >= r.start && s.line <= r.end).flatMap((s) => callTargets(calls.impls, s));
    if (!hits.size || !inRange.length || !called.some((t) => reaches(t, hits)) || inRange.some((t) => reaches(t, hits))) return [];
    const names = [...new Set(inRange.map((t) => t.split("#")[1]))].join(", ");
    return [`edge ${i + 1} ${e.from} -> ${e.to}: ${r.path}#L${r.start}-L${r.end} calls ${names}, not ${label}; point the edge at what these lines call, or cite the line that calls ${label}`];
  });
}

const PATH_IN_EVIDENCE = /(?<![\w/.-])((?:[\w.-]+\/)+[\w.-]*\w|[\w-]+\.(?:md|json|toml|ya?ml|tf|lock|txt|cfg|ini|mod))(?::(\d+)(?:-(\d+))?)?/g;

