import path from "node:path";
import * as Effect from "effect/Effect";
import { exists, listFiles, readText, remove, trackedFiles, writeJSON, writeJSONL, type Atlas, type Io, type Lines } from "./core/io.ts";
import { loadFacts, type Facts } from "./facts/load.ts";
import { readChange, loadChangeNarration } from "./techniques/diff/schema.ts";
import { CITE_RE, citedRange, citationGroups, markdownLines } from "./claims/citations.ts";
import { describeSize, overBudget } from "./core/budget.ts";
import { hash16, loadAudits, loadClaims, describeAudits, type Audit, type Claim, type Problem, type Evidence, type EvidenceRange, type LineEvidence } from "./claims/claims.ts";
import { plural, sample } from "./core/text.ts";
import { loadModel, modelStyles, READABLE_ZOOM, viewerZoom, within } from "./techniques/model/views.ts";
import { CHARTS } from "./techniques/charts/charts.ts";
import { EMBED_RE, uncitedEndings, loadPages, pageEmbeds } from "./claims/pages.ts";
import { pinsLines, walkthroughLanes } from "./techniques/walkthrough/schema.ts";
import { loadWalkthroughs } from "./techniques/walkthrough/load.ts";
import { loadDiagrams, type ParsedDiagram } from "./techniques/views/diagram.ts";
import { loadEvals } from "./techniques/evals/evals.ts";
import { findScopes, scopeChain, callTargets } from "./facts/calls.ts";
import type { Calls } from "./facts/schema.ts";
import { describeRules, parseRules, ruleFacts, runRules } from "./techniques/rules/rules.ts";
import { describeReflexion, writeReflexion } from "./techniques/reflexion/reflexion.ts";
import { checkQueryEmbeds } from "./techniques/query/query.ts";

const CHANGE_WORDS = 300;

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
  const problems: Problem[] = [];
  const problem = (file: string, text: string, pending?: true) => void problems.push({ file, text, ...(pending && { pending }) });
  const claims: Claim[] = [];
  const titleClaim = (kind: "walkthrough" | "view", slug: string, title: string, before: number) =>
    claims.push({ id: `${slug}#title`, key: hash16(`${slug}\ntitle\n${title}`), kind, page: slug, claim: title, evidence: claims.slice(before).flatMap((c) => c.evidence) });
  const files: { at: string; claims?: number; size?: string }[] = [];
  let unverified = 0;
  const todos: string[] = [];

  const evidenceFor = (file: string, p: string, a: number, b: number, where: string, read: Lines = lines) => Effect.gen(function* () {
    const fail = (error: string): LineEvidence => {
      problem(file, `${where}: ${p}#L${a}-L${b} ${error}`);
      return { path: p, start: a, end: b, ok: false, error };
    };
    if (read === lines && !tracked.has(p)) return fail("untracked path");
    const L = yield* read(p);
    if (!L) return fail("missing at atlas commit");
    if (a < 1 || b < a || b > L.length) return fail(`range outside 1-${L.at(-1) === "" ? L.length - 1 : L.length}`);
    const first = L[a - 1]!.trim();
    if (/^([)\]}][)\]},;.\s]*)?$/.test(first)) return fail(`starts on ${first ? `\`${first}\`` : "a blank line"}, which says nothing; start the range at the line the claim is about`);
    return { path: p, start: a, end: b, ok: true, sha256: hash16(L.slice(a - 1, b).join("\n")) } satisfies LineEvidence;
  });
  const citations = (file: string, items: RegExpExecArray[], where: string, read: Lines = lines): Io<Evidence[]> => Effect.forEach(items, (m) => m[4]
    ? Effect.map(hasCommit(m[4]), (ok): Evidence => { if (!ok) problem(file, `${where}: unknown commit ${m[4]}`); return { commit: m[4]!, ok }; })
    : ((r) => evidenceFor(file, r.path, r.start, r.end, where, read))(citedRange(m)));

  const pages = yield* loadPages(atlas);
  const views = new Set((yield* listFiles(atlas.content("views"))).map((f) => path.basename(f)));
  const slugs = new Set(pages.map((p) => p.slug));
  const walkthroughs = yield* loadWalkthroughs(atlas);
  const walkthroughIds = new Set(walkthroughs.map((w) => w.id));
  const evalFiles = yield* loadEvals(atlas);
  for (const e of evalFiles) for (const p of e.problems) problem(`eval/${e.id}`, `eval/${e.id}: ${p}`);
  const evals = new Set(evalFiles.map((e) => e.id));
  const agentFiles = new Set((yield* listFiles(atlas.content("agent-files"))).map((f) => path.relative(atlas.content("agent-files"), f)));
  const unwritten: Record<string, (arg: string) => string | null> = {
    view: (a) => [".json", ".html"].some((x) => views.has(a + x)) ? null : `has no content/views/${a}.json or .html`,
    walkthrough: (a) => walkthroughIds.has(a) ? null : `has no content/walkthroughs/${a}.json`,
    eval: (a) => evals.has(a) ? null : `has no content/evals/${a}.json`,
    agentfile: (a) => agentFiles.has(a) ? null : `has no content/agent-files/${a}`,
  };
  const proseClaims = (kind: "page" | "rules", slug: string, file: string, text: string, offset: number) => Effect.gen(function* () {
    let n = 0;
    for (const [li, { line, prose }] of markdownLines(text).entries()) {
      if (!prose) continue;
      const at = `${file}:${li + 1 + offset}`;
      if (/\bUNVERIFIED:/.test(line)) unverified++;
      if (/\bTODO:/.test(line)) todos.push(at);
      for (const [, , kind, arg] of line.matchAll(EMBED_RE)) {
        if (kind === "chart" && !(CHARTS as readonly string[]).includes(arg)) problem(file, `${at}: chart:${arg} is not a chart; use ${CHARTS.join(", ")}`);
        const missing = unwritten[kind]?.(arg);
        if (missing) problem(file, `${at}: ${kind}:${arg} ${missing}`, true);
      }
      for (const m of line.matchAll(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g)) if (!slugs.has(m[1])) problem(file, `${at}: [[${m[1]}]] has no content/pages/${m[1]}.md`, true);
      for (const sentence of Map.groupBy(citationGroups(line), (g) => g.sentence).values()) {
        const evidence = yield* citations(file, sentence.flatMap((g) => g.items), at);
        for (const g of sentence) claims.push({ id: `${slug}#${++n}`, key: hash16(slug + "\n" + g.claim), kind, page: slug, line: li + 1 + offset, claim: g.claim, evidence });
      }
    }
    files.push({ at: file, claims: n });
  });
  for (const page of pages) {
    yield* proseClaims("page", page.slug, page.slug, page.body, page.bodyOffset);
    if (page.kind !== "note") for (const u of uncitedEndings(page.body)) problem(page.slug, `${page.slug}:${u.line + page.bodyOffset}: ends without a citation: ${JSON.stringify(u.text.length > 80 ? u.text.slice(0, 79) + "…" : u.text)}; cite it, mark it UNVERIFIED:, or make the page kind: note`);
    if (page.slug === "guide") {
      const pictures = pageEmbeds(page.body).filter((e) => ["view", "model", "walkthrough"].includes(e.kind)).length;
      if (pictures < 3) problem("guide", `guide: ${pictures} diagrams; embed at least 3 (view:, model: or walkthrough:)`);
    }
  }
  if (pages.some((p) => pageEmbeds(p.body).some((e) => e.kind === "query"))) problems.push(...checkQueryEmbeds(yield* facts, pages));

  for (const { id, value: spec, problems: shape } of walkthroughs) {
    const slug = `walkthrough/${id}`, before = claims.length;
    for (const p of shape) problem(slug, `${slug}: ${p}`);
    if (!spec) { files.push({ at: slug, claims: 0 }); continue; }
    const nodes = spec.steps.flatMap((s) => [s, ...s.branches]);
    if ([spec, ...nodes].some((x) => x.flow !== undefined)) problem(slug, `${slug}: delete the flow fields \`atlas flow\` left once every step is written`);
    const steps = spec.steps.length;
    if (steps < 3 || steps > 12) problem(slug, `${slug}: ${steps} main steps (3-12; branches do not count)`);
    for (const s of spec.steps) {
      if (!s.from || !s.to) problem(slug, `${slug}/${s.id}: name its from and to, the parts of the system its arrow in the diagram joins`);
      else if (s.from === s.to) problem(slug, `${slug}/${s.id}: its arrow starts and ends at ${s.from}; point its to at what it hands work to, or make it a branch of the step that calls it`);
    }
    const lanes = walkthroughLanes(spec);
    if (lanes.length > 8) problem(slug, `${slug}: ${lanes.length} lanes (${lanes.join(", ")}), at most 8; merge parts a reader need not tell apart`);
    const ids = new Set(nodes.map((n) => n.id));
    for (const q of spec.quiz) {
      if (!ids.has(q.node)) problem(slug, `${slug}: quiz node ${q.node} is not a node`);
      if (!(q.answer >= 0 && q.answer < q.options.length)) problem(slug, `${slug}: quiz answer out of range: ${q.q}`);
    }
    for (const [i, node] of nodes.entries()) {
      if (!node.label || !node.text) problem(slug, `${slug}/${node.id}: write its label and text (a skeleton from \`atlas flow\` leaves them empty)`);
      if (node.boundary && !node.boundary.note) problem(slug, `${slug}/${node.id}: a boundary needs a note saying how control gets across`);
      const evs = yield* Effect.forEach(node.code, (c) => Effect.gen(function* () {
        if (!c.expect.length) problem(slug, `${slug}/${node.id}: add at least one expect string so the snippet of ${c.path} is checked`);
        const ranges = yield* Effect.forEach(c.lines, ([a, b]) => evidenceFor(slug, c.path, a, b ?? a, `${slug}/${node.id}`));
        const L = (yield* lines(c.path)) ?? [];
        const text = ranges.filter((e) => e.ok).flatMap((e) => L.slice(e.start - 1, e.end)).join("\n");
        if (ranges.every((e) => e.ok)) for (const x of c.expect) {
          if (!text.includes(x)) problem(slug, `${slug}/${node.id}: expected ${JSON.stringify(x)} not in ${c.path} ${JSON.stringify(c.lines)}`);
          else if (!pinsLines(L.join("\n"), x)) problem(slug, `${slug}/${node.id}: expect ${JSON.stringify(x)} occurs more than once in ${c.path}, so it would still match if the lines moved; expect text only these lines have`);
        }
        return ranges;
      })).pipe(Effect.map((e) => e.flat()));
      claims.push({ id: `${slug}#${node.id}`, key: hash16(slug + "\n" + node.id + "\n" + node.text), kind: "walkthrough", page: slug, line: i + 1, claim: node.text, evidence: evs });
    }
    if (spec.title) titleClaim("walkthrough", slug, spec.title, before);
    if (spec.omits) claims.push({ id: `${slug}#omits`, key: hash16(`${slug}\nomits\n${spec.omits}`), kind: "walkthrough", page: slug, claim: spec.omits, evidence: [] });
    files.push({ at: slug, claims: claims.length - before });
  }

  const diagrams = yield* loadDiagrams(atlas);
  const { calls } = yield* facts;
  const uses = calls ? usesOf(calls, yield* facts) : [];
  for (const dg of diagrams) {
    const slug = `view/${dg.id}`, before = claims.length;
    for (const e of dg.problems) problem(slug, `${slug}: ${e}`);
    if (calls && dg.value) for (const m of missedTargets(calls, uses, dg.value)) problem(slug, `${slug} ${m}`);
    for (const r of dg.refs) {
      const ev = yield* evidenceFor(slug, r.path, r.start, r.end, `${slug} ${r.where}`);
      claims.push({ id: `${slug}#${r.where}`, key: hash16(`${slug}\n${r.where}\n${r.text}`), kind: "view", page: slug, line: 0, claim: r.text, evidence: [ev] });
    }
    if (dg.value?.title) titleClaim("view", slug, dg.value.title, before);
    files.push({ at: slug, claims: claims.length - before, ...(dg.value && { size: describeSize(dg.value.nodes.length, dg.value.edges.length) }) });
  }

  for (const f of yield* listFiles(atlas.content("changes"), ".json")) {
    const id = path.basename(f, ".json"), slug = `change/${id}`;
    const facts = yield* readChange(atlas, id);
    if (!facts) { problem(slug, `${slug}: no facts/changes/${id}.json; run \`atlas diff <base>..<head> --id ${id}\` first`); continue; }
    const { value: n, problems: shape } = yield* loadChangeNarration(atlas, id);
    for (const p of shape) problem(slug, `${slug}: ${p}`);
    if (!n) continue;
    const atHead = atlas.at(facts.head);
    for (const x of n.chapters.flatMap((c) => c.files)) if (!facts.files.some((y) => y.path === x)) problem(slug, `${slug}: chapter file ${x} is not in the change`);
    const drawn = new Set(facts.diagram.nodes.map((x) => x.id));
    n.chapters.forEach((c, i) => { for (const x of c.nodes) if (!drawn.has(x)) problem(slug, `${slug}: chapter ${i + 1} names ${x}, which the diagram does not draw; pick its nodes from diagram.nodes in facts/changes/${id}.json`); });
    const texts = [{ where: "intent", text: n.intent }, ...n.chapters.map((c, i) => ({ where: `chapter ${i + 1}`, text: c.text })), ...n.callouts.map((c, i) => ({ where: `callout ${i + 1}`, text: c.text }))];
    const words = texts.reduce((sum, { text }) => sum + text.replace(CITE_RE, "").split(/\s+/).filter(Boolean).length, 0);
    if (words > CHANGE_WORDS) problem(slug, `${slug}: the narration has ${words} words, over the ${CHANGE_WORDS} a change page leaves to text; the diagram carries the rest`);
    for (const { where, text } of texts) for (const g of citationGroups(text)) yield* citations(slug, g.items, `${slug} ${where} at ${facts.head.slice(0, 8)}`, atHead);
  }

  const checkModel = (model: any, at: Record<string, string>, parsedViews: any[], crossesNoCode: Set<string>) => Effect.gen(function* () {
    const allRelations: Record<string, any> = { ...model.relations, ...model.deployments.relations };
    const end = (x: any): string => x.model ?? x.deployment;
    const items: [string, string, any][] = [
      ...Object.entries<any>(model.elements ?? {}).map(([k, v]): [string, string, any] => ["element", k, v]),
      ...Object.entries<any>(model.relations ?? {}).map(([k, v]): [string, string, any] => ["relation", k, v]),
      ...Object.entries<any>(model.deployments.relations).map(([k, v]): [string, string, any] => ["deployment", k, v]),
      ...Object.entries<any>(model.deployments.elements).filter(([, v]) => v.kind || v.metadata).map(([k, v]): [string, string, any] => ["deployment", k, v]),
    ];
    const code = new Map<string, EvidenceRange[]>();
    const relations: { where: string; target: string; ranges: EvidenceRange[] }[] = [];
    const generated = (item: any) => (item.tags ?? []).includes("generated");
    const describe = (item: any): string => item.description?.md ?? item.description?.txt ?? item.description ?? "";
    const relationEvidence = new Map<string, Evidence[]>();
    const drawn = (e: any): Evidence[] => e.relations.flatMap((id: string) => relationEvidence.get(id) ?? []);
    for (const [kind, key, item] of items) {
      const label = item.source ? `${end(item.source)} -> ${end(item.target)}` : key;
      const where = `${at[`${kind} ${key}`]}: model ${kind} ${label}`;
      const description = describe(item);
      if (/\bTODO:/.test(`${item.title ?? ""} ${description}`)) todos.push(where);
      const evidence = yield* citations("model", [...String(item.metadata?.evidence ?? "").matchAll(CITE_RE)], where);
      if (!evidence.some((e) => "path" in e)) problem("model", `${where}: cites no lines; its evidence needs a ⟦path#La-Lb⟧ citation (see \`atlas brief model\`)`);
      const ranges = evidence.flatMap((e) => ("path" in e && e.ok ? [e] : []));
      if (kind === "element") code.set(key, ranges);
      if (item.source) relationEvidence.set(key, evidence);
      if (kind === "relation" && !generated(item) && !crossesNoCode.has(key)) relations.push({ where, target: item.target.model, ranges });
      if (!generated(item)) {
        const claim = `${item.title ?? label}${description ? ": " + description : ""}`;
        claims.push({ id: `model/${kind}/${label}`, key: hash16(`model\n${kind}\n${label}\n${claim}`), kind: "model", page: "model", claim, evidence });
      }
    }
    const { owner, files } = yield* facts;
    const ownsCode = (id: string, f: string) => !!owner[f] && within(id, `system.${owner[f]}`);
    if (calls) for (const r of relations) {
      const owned = new Set(Object.keys(owner).filter((f) => !files[f].test && within(`system.${owner[f]}`, r.target)));
      const cited = [...code].filter(([id]) => within(id, r.target)).flatMap(([id, rs]) => rs.filter((t) => ownsCode(id, t.path)));
      const hits = Object.values(calls.scopes).filter((s) => owned.has(s.file) || cited.some((t) => s.file === t.path && s.start >= t.start && s.end <= t.end)).map((s) => s.id);
      const names = callsElsewhere(calls, uses, r.ranges, new Set(hits));
      if (names) problem("model", `${r.where}: its evidence calls or names ${names}, not code in ${r.target}; cite the line that calls into ${r.target}`);
    }
    const styles = modelStyles(model);
    const views: { at: string; size: string }[] = [];
    const merged: { where: string; e: any }[] = [];
    for (const v of Object.values<any>(model.views ?? {})) {
      if (!v.sourcePath) continue;
      const where = `${at[`view ${v.id}`]}: model view ${v.id}`;
      const nodes = (v.nodes ?? []).filter((n: any) => !n.children?.length).length, edges = (v.edges ?? []).length;
      views.push({ at: `model view ${v.id}`, size: describeSize(nodes, edges) });
      const over = overBudget(nodes, edges);
      if (over) problem("model", `${where}: ${over}, not counting the parent boxes LikeC4 draws around included elements (split it by area, exclude #weak relations and shared utility components, or show the whole picture on the dependency matrix)`);
      const zoom = yield* viewerZoom(v, styles);
      if (zoom < READABLE_ZOOM) problem("model", `${where}: the viewer opens it at zoom ${zoom.toFixed(2)}, below the ${READABLE_ZOOM} at which its text reads; split it where its question splits, such as one view per stage or per container it crosses, and keep edge titles to a few words (\`atlas model ${v.id}\` prints its zoom)`);
      for (const e of v.edges ?? []) if (e.relations.length > 1 && (!e.label || e.label === "[...]")) merged.push({ where: `${at[`view ${v.id}`]} ${v.id}`, e });
      if (generated(v)) continue;
      const title = [v.title, describe(v)].filter(Boolean).join(": ");
      if (title) claims.push({ id: `model/view/${v.id}`, key: hash16(`model\nview\n${v.id}\n${title}`), kind: "model", page: "model", claim: title, evidence: (v.edges ?? []).flatMap(drawn) });
      for (const e of v.edges ?? []) {
        if (!e.label || e.label === "[...]" || e.relations.some((id: string) => allRelations[id].title === e.label)) continue;
        const claim = `${e.source} -> ${e.target}: ${e.label}`;
        claims.push({ id: `model/view/${v.id}/${e.source} -> ${e.target}`, key: hash16(`model\nview\n${v.id}\n${claim}`), kind: "model", page: "model", claim, evidence: drawn(e) });
      }
    }
    for (const group of Map.groupBy(merged, ({ e }) => `${e.source} -> ${e.target}`).values()) {
      const { source, target } = group[0]!.e;
      const relations = new Set<string>(group.flatMap(({ e }) => e.relations));
      const titles = [...new Set<string>([...relations].map((id) => allRelations[id].title).filter(Boolean))];
      problem("model", `model ${group.length > 1 ? "views" : "view"} ${group.map((g) => g.where).join(", ")}: edge ${source} -> ${target} merges ${relations.size} relations${titles.length ? ` (${sample(titles.map((t) => `'${t}'`), 3)})` : ""} and has no one title; say what they carry in one title: include ${source} -> ${target} with { title '…' } in ${group.length > 1 ? "each" : "the"} view${model.elements[source] && model.elements[target] ? `, or declare the relation ${source} -> ${target} itself with that title and its evidence, which titles the edge in every view that draws both; a relation between their parents or children does not` : ""}`);
    }
    const refs = (x: unknown): string[] => Array.isArray(x) ? x.flatMap(refs) : x && typeof x === "object" ? Object.entries(x).flatMap(([k, v]) => (k === "model" && typeof v === "string" ? [v] : refs(v))) : [];
    for (const v of parsedViews) if (v.viewOf) for (const id of new Set(refs(v.rules))) {
      const name = id.slice(id.lastIndexOf(".") + 1);
      if (id !== name && model.elements[name]) problem("model", `${at[`view ${v.id}`]}: model view ${v.id}: ${id} shares its name with the top-level ${name}, and a view of ${v.viewOf} resolves a bare \`${name}\` to ${id}; drop \`of ${v.viewOf}\` and name nested elements by their full id`);
    }
    return { items: items.length, views };
  });

  const modelEmbeds = pages.flatMap((p) => pageEmbeds(p.body).filter((e) => e.kind === "model").map((e) => ({ page: p.slug, at: `${p.slug}:${e.li + 1 + p.bodyOffset}`, view: e.arg })));
  const modelStats = !model ? null : yield* loadModel(atlas).pipe(
    Effect.flatMap((loaded) => Effect.gen(function* () {
      for (const e of modelEmbeds) if (!loaded?.model.views[e.view]) problem(e.page, `${e.at}: model:${e.view} is not a view in content/model`, true);
      if (!loaded) return null;
      const before = claims.length;
      const reflexion = yield* writeReflexion(atlas, loaded.model, yield* facts);
      const stats = yield* checkModel(loaded.model, loaded.at, loaded.parsedViews, new Set(reflexion.unchecked.filter((u) => u.why.includes("runtime")).map((u) => u.id)));
      files.push({ at: "model", claims: claims.length - before }, ...stats.views);
      for (const p of reflexion.problems) problem("reflexion", p);
      for (const p of reflexion.unjudged) problem("reflexion", p, true);
      return { ...stats, reflexion };
    })),
    Effect.catchTag("ModelInvalid", (e) => Effect.sync(() => { for (const p of e.errors) problem("model", p); return null; })),
  );

  let rules = null;
  if (yield* exists(atlas.content("rules.md"))) {
    const text = yield* readText(atlas.content("rules.md"));
    yield* proseClaims("rules", "invariants", "rules.md", text, 0);
    const loaded = yield* facts;
    const r = runRules(ruleFacts(loaded), loaded.head, parseRules(text));
    for (const p of r.problems) problem("rules.md", p);
    yield* writeJSON(atlas.build("rules.json"), r);
    rules = r;
  } else yield* remove(atlas.build("rules.json"));

  const byKey = new Map(claims.map((c) => [c.key, c]));
  const audits: Audit[] = [];
  const rows = yield* loadAudits(atlas);
  for (const { file, line, problems: ps } of rows) for (const p of ps) problem(`audits/${file}`, `${file}:${line}: ${p}`);
  const current = new Map(rows.flatMap(({ value: row }) => (row ? [[row.key, row] as const] : [])));
  for (const row of current.values()) {
    const c = byKey.get(row.key);
    if (!c) continue;
    audits.push({ page: c.page, claim: c.id, verdict: row.verdict, note: row.note, by: row.by });
    if (row.verdict === "wrong") problem(c.page, `${c.id}: audited wrong: ${row.note}; rewrite or delete the claim, which retires this row, or, if its text stays, have the verifier re-audit it`);
  }

  const unchecked = model ? [] : (yield* loadClaims(atlas).pipe(Effect.orElseSucceed(() => []))).filter((c) => c.kind === "model" && c.head === head);
  yield* writeJSONL(atlas.build("claims.jsonl"), [...claims.map((c) => ({ head, ...c })), ...unchecked]);
  return { head, claims, files, unverified, todos, problems, model: modelStats, modelSkipped: model ? null : modelEmbeds.map((e) => `${e.at} model:${e.view}`), audits, rules };
});

interface Use { file: string; line: number; to: string }
function usesOf(calls: Calls, { graph, files }: Pick<Facts, "graph" | "files">): Use[] {
  const sites = calls.sites.flatMap((s) => [...(s.via === "service" ? [s.service] : []), ...callTargets(calls.impls, s)].map((to) => ({ file: s.file, line: s.line, to })));
  const refs = graph.refs.flatMap((r) => (r.kind === "value" ? r.lines.map((line) => ({ file: graph.decls[r.from]!.file, line, to: r.to })) : []));
  const imports = Object.entries(files).flatMap(([file, f]) => f.imports.flatMap((i) => (i.file && !i.typeOnly ? (i.names ?? []).map((n) => `${i.file}#${n}`).filter((to) => graph.decls[to]).map((to) => ({ file, line: i.line, to })) : [])));
  return [...sites, ...refs, ...imports];
}

function missedTargets(calls: Calls, uses: Use[], spec: ParsedDiagram): string[] {
  return spec.edges.flatMap((e, i) => {
    if (!e.ref || e.dashed) return [];
    const r = e.ref, label = spec.nodes.find((n) => n.id === e.to)?.label ?? "";
    const names = callsElsewhere(calls, uses, [r], new Set(findScopes(calls, label)));
    return names ? [`edge ${i + 1} ${e.from} -> ${e.to}: ${r.path}#L${r.start}-L${r.end} calls or names ${names}, not ${label}; point the edge at what these lines call, or cite the line that calls ${label}`] : [];
  });
}

function callsElsewhere(calls: Calls, uses: Use[], ranges: EvidenceRange[], target: Set<string>) {
  const reaches = (id: string) => target.has(id) || scopeChain(calls.scopes, id).some((p) => target.has(p));
  const inRange = uses.filter((u) => ranges.some((r) => u.file === r.path && u.line >= r.start && u.line <= r.end)).map((u) => u.to);
  const overlapped = Object.values(calls.scopes).filter((s) => ranges.some((r) => s.file === r.path && s.start <= r.end && s.end >= r.start)).map((s) => s.id);
  if (!target.size || !inRange.length || !uses.some((u) => reaches(u.to)) || [...inRange, ...overlapped].some(reaches)) return null;
  return [...new Set(inRange.map((t) => t.split("#")[1]))].join(", ");
}

export function checkText(r: CheckResult) {
  const L: string[] = [];
  L.push(`check @ ${r.head.slice(0, 8)}: ${plural(r.claims.length, "claim")}`);
  const problems = r.problems.filter((p) => !p.pending), pending = r.problems.filter((p) => p.pending);
  for (const at of new Set([...r.files.map((f) => f.at), ...r.problems.map((p) => p.file)])) {
    const f = r.files.find((x) => x.at === at), mine = problems.filter((p) => p.file === at).length, waiting = pending.filter((p) => p.file === at).length;
    L.push(`  ${at}: ${[f?.claims !== undefined && plural(f.claims, "claim"), f?.size, mine ? plural(mine, "problem") : "no problems", waiting && `${waiting} pending`].filter(Boolean).join("; ")}`);
  }
  if (r.modelSkipped) L.push(`model: not checked (--no-model): model evidence, reflexion and ${r.modelSkipped.length} model: embeds${r.modelSkipped.length ? ` (${r.modelSkipped.join(", ")})` : ""}, and build/claims.jsonl keeps the model claims of the last full check`);
  if (r.audits.length) L.push(`audits: ${describeAudits(r.audits)}`);
  if (r.unverified) L.push(`UNVERIFIED markers: ${r.unverified}`);
  if (r.todos.length) L.push(`TODO markers: ${r.todos.length} (${r.todos.join(", ")})`);
  if (r.rules) L.push(`rules: ${r.rules.summary.rules} (${describeRules(r.rules.summary)}); details in build/rules.json and \`atlas rules\``);
  const rx = r.model?.reflexion;
  const found = rx && describeReflexion(rx);
  if (found) L.push(`reflexion: ${found}; \`atlas reflexion --class <class>\` lists them`);
  L.push(problems.length ? `${problems.length} problems:` : "no problems");
  for (const p of problems.slice(0, 60)) L.push("  " + p.text);
  if (problems.length > 60) L.push(`  … ${problems.length - 60} more`);
  if (pending.length) L.push(`${pending.length} pending, waiting on content not written yet or divergences and absences not judged yet; check exits 1 until then:`);
  for (const p of pending) L.push("  " + p.text);
  return L.join("\n");
}
