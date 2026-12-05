import path from "node:path";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { Marked } from "marked";
import { diffLines } from "diff";
import { CITE_RE, citation, citedRange, citationGroups, markdownLines } from "../claims/citations.ts";
import { ROOT } from "../core/config.ts";
import { esc, plural, q } from "../core/text.ts";
import { type CitedMap, linker, plainText } from "../core/labels.ts";
import { VERDICTS, auditTally, describeAudits, type Audit, type Claim, type EvidenceRange } from "../claims/claims.ts";
import { copyFile, exists, listFiles, makeDirectory, readDirectory, readJSON, readText, remove, likec4, loadLines, writeText, type Atlas } from "../core/io.ts";
import { loadFacts, readFact, readOptionalFact } from "../facts/load.ts";
import { readChange } from "../techniques/diff/schema.ts";
import type { Reflexion } from "../techniques/reflexion/reflexion.ts";
import { clustered } from "../facts/schema.ts";
import { type WalkthroughSpec, walkthroughLanes, type WalkthroughFile, type WalkthroughNode } from "../techniques/walkthrough/schema.ts";
import { loadWalkthroughs } from "../techniques/walkthrough/load.ts";
import { describeRules, type RulesResult } from "../techniques/rules/rules.ts";
import { CHARTS, type Chart } from "../techniques/charts/charts.ts";
import { EMBED_RE, NAV_GROUPS, loadPages, pageEmbeds } from "../claims/pages.ts";
import { loadDiagrams, type ParsedDiagram } from "../techniques/views/diagram.ts";
import { loadEvals, type EvalFile } from "../techniques/evals/evals.ts";
import { invariantsPage } from "../techniques/rules/site.ts";
import { loadRefresh } from "../claims/refresh.ts";
import { exploreSite } from "../techniques/query/explore.ts";
import { reflexionPage } from "../techniques/reflexion/site.ts";
import { changePage } from "../techniques/diff/site.ts";
import { siteScript } from "./script.ts";
import { drawFigure, layoutGraph, layoutSequence, themedBox, themedLine, type Graph, type Laid } from "../core/figure.ts";
import { modelGraph, modelStyles, viewerLayout } from "../techniques/model/views.ts";
import { bars, chip, code, commitChip, figure, island, withCode, type CiteChip } from "../core/html.ts";
import { flattenMarkdownOrString, type LayoutedView } from "likec4/core/types";

const MAX_LINES = 160;
const TECHNIQUE_ASSETS = ["model", "query", "reflexion", "walkthrough", "diff"].map((t) => path.join(ROOT, "lib/techniques", t, "assets"));
const marked = new Marked({ renderer: { codespan: ({ text }) => code(text) } });

const loadChartFacts = (atlas: Atlas) => Effect.all({ hot: readFact(atlas, "hotspots"), coup: readFact(atlas, "coupling"), clusters: readOptionalFact(atlas, "clusters"), modules: readFact(atlas, "modules"), gs: readFact(atlas, "git-summary") });
type ChartFacts = Effect.Success<ReturnType<typeof loadChartFacts>>;
interface ModelView { id: string; title: string; description: string; laid: Laid<never> }
type Ref = EvidenceRange & { text: string };
interface NavItem { group: string; href: string; title: string; order: number }

type Checked = { model: boolean; claims: readonly Claim[]; audits: Audit[]; rules: RulesResult | null; reflexion: Reflexion | null };
export const buildSite = (atlas: Atlas, checked: Checked) =>
  Effect.gen(function* () {
    const out = atlas.build("site");
    yield* remove(out);
    yield* makeDirectory(path.join(out, "assets"));
    for (const dir of [path.join(ROOT, "site/assets"), ...TECHNIQUE_ASSETS]) for (const f of yield* readDirectory(dir)) yield* copyFile(path.join(dir, f), path.join(out, "assets", f));
    yield* writeText(path.join(out, "assets", "site.js"), siteScript());

    const input = yield* loadSite(atlas, out, checked);
    if (input.viewerOk) {
      const viewer = path.join(out, "model", "index.html");
      yield* writeText(viewer, (yield* readText(viewer)).replace("</head>", `<link rel="stylesheet" href="../assets/viewer.css"></head>`));
    }
    const cited = input.claims.flatMap((c) => c.evidence.flatMap((e) => ("path" in e ? [e.path] : [])));
    const lines = yield* loadLines(atlas.at(input.head), [...Object.keys(input.graphFacts.files), ...cited, ...input.agentFiles.keys()]);
    const site = renderSite(atlas, input, lines);
    yield* Effect.forEach(site.files, ([rel, html]) => writeText(path.join(out, rel), html), { concurrency: 16, discard: true });
    yield* input.explore.write(site.shell, lines, out);
    return { out, ...site.counts };
  });

const loadSite = (atlas: Atlas, out: string, { model, claims, audits, rules, reflexion }: Checked) =>
  Effect.gen(function* () {
    const texts = (dir: string, ext?: string) => Effect.flatMap(listFiles(dir, ext), (files) => Effect.forEach(files, (f) => Effect.map(readText(f), (text) => ({ rel: path.relative(dir, f).replace(/\\/g, "/"), text }))));
    const mdir = atlas.content("model");
    const build = (args: string[], failure: string) =>
      model ? Effect.gen(function* () {
        const r = yield* likec4(args);
        if (r.code !== 0) yield* Console.error(`atlas: ${failure}\n` + (r.stderr || r.stdout).slice(-800));
        return r.code === 0;
      }) : Effect.succeed(false);
    const changes = (yield* Effect.forEach(yield* listFiles(atlas.facts("changes"), ".json"), (f) => readChange(atlas, path.basename(f, ".json")))).flatMap((c) => (c ? [c] : [])).sort((a, b) => a.date.localeCompare(b.date));
    const graphFacts = yield* loadFacts(atlas);
    const likec4Model = model ? yield* readJSON(atlas.build("likec4-model.json")) : null;
    const src = atlas.build("model-src");
    const styles = likec4Model && modelStyles(likec4Model);
    const views = styles ? Object.values<LayoutedView>(likec4Model.views) : [];
    if (styles) {
      yield* remove(src);
      for (const f of yield* listFiles(mdir)) yield* writeText(path.join(src, path.relative(mdir, f)), yield* readText(f));
      if (atlas.config.repoUrl) yield* writeText(path.join(src, "links.generated.c4"), modelLinks(likec4Model, linker(atlas.config.repoUrl, graphFacts.head)));
      for (const v of views) yield* writeText(path.join(src, ".likec4", `${v.id}.likec4.snap`), JSON.stringify(yield* viewerLayout(v, styles)));
    }
    const modelViews: ModelView[] = styles ? yield* Effect.forEach(views, (v) => Effect.map(layoutGraph(modelGraph(v, styles)), (laid) => ({ id: v.id, title: v.title ?? v.id, description: flattenMarkdownOrString(v.description) ?? "", laid }))) : [];
    return {
      head: graphFacts.head,
      graphFacts,
      explore: exploreSite(atlas, graphFacts, graphFacts.head),
      claims,
      audits,
      refresh: yield* loadRefresh(atlas),
      pages: yield* loadPages(atlas),
      walkthroughs: (yield* loadWalkthroughs(atlas)).flatMap(({ id, value }) => (value ? [{ id, spec: value, laid: layoutSequence(walkthroughGraph(value)) }] : [])),
      views: yield* texts(atlas.content("views"), ".html"),
      diagrams: new Map(yield* Effect.forEach((yield* loadDiagrams(atlas)).flatMap((d) => (d.value && !d.problems.length ? [{ id: d.id, d: d.value }] : [])), ({ id, d }) =>
        Effect.map(layoutGraph(diagramGraph(d)), (laid) => [id, { d, laid }] as const))),
      evals: Object.fromEntries((yield* loadEvals(atlas)).flatMap(({ id, value }) => (value ? [[id, value] as const] : []))),
      agentFiles: new Map((yield* texts(atlas.content("agent-files"))).map((a) => [a.rel, a.text])),
      facts: yield* loadChartFacts(atlas),
      modelViews,
      viewerOk: yield* build(["build", src, "-o", path.join(out, "model"), "--base", "./", "--use-hash-history", "--title", `${atlas.config.name} architecture`], "likec4 build failed; the model page will list views without the viewer"),
      rules,
      changes: yield* Effect.forEach(changes, (c) => Effect.map(changePage(atlas, c), (page) => ({ ...c, page }))),
      reflexion,
      summary: (yield* exists(atlas.facts("SUMMARY.md"))) ? yield* readText(atlas.facts("SUMMARY.md")) : "",
    };
  });

function renderSite(atlas: Atlas, { head, graphFacts, explore, claims, audits, refresh, pages, walkthroughs, views, diagrams, evals, agentFiles: drafts, facts, modelViews, viewerOk, rules, changes, reflexion, summary }: Effect.Success<ReturnType<typeof loadSite>>, lines: (p: string) => string[] | null) {
  const short = head.slice(0, 8);
  const link = linker(atlas.config.repoUrl, head);
  const claimById = new Map(claims.map((c) => [c.id, c]));
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const agentFiles = [...drafts.keys()];
  const auditOf = new Map(audits.map((a) => [a.claim, a]));
  const pageAudits = (page: string) => audits.filter((a) => a.page === page);
  const allAudits = auditTally(audits);

  const viewerHref = (id: string) => (viewerOk ? `model/index.html#/view/${encodeURIComponent(id)}/` : "#");
  const modelFigure = (id: string, caption: string, up: string) => {
    const v = modelViews.find((v) => v.id === id);
    if (!v) return `<div class="cards"><a class="card" href="${up}${viewerHref(id)}"><span class="t">${esc(caption || id)}</span><span class="s">Open in the interactive model viewer</span></a></div>`;
    const open = viewerOk ? ` <a href="${up}${viewerHref(id)}">Open in the viewer</a>` : "";
    return figure(drawFigure(`mv-${v.id}`, v.title, v.laid, () => ""), `${withCode(caption || v.title)}.${open}`);
  };

  const nav: NavItem[] = [];
  const add = (group: string, href: string, title: string, order = 100) => nav.push({ group, href, title, order });
  add("Start", "index.html", "Home", 0);
  for (const p of pages) if (p.slug !== "index") add(p.group, `${p.slug}.html`, p.meta.navTitle ?? p.title, p.order);
  for (const w of walkthroughs) add("Flows", `walkthroughs/${w.id}.html`, w.spec.navTitle ?? w.spec.label ?? w.id, w.spec.order ?? 100);
  if (modelViews.length || viewerOk) add("Architecture", "architecture.html", "Architecture model", 10);
  add("Architecture", "facts.html", "Structure and history", 20);
  if (rules) add("Architecture", "invariants.html", "Invariants", 30);
  for (const n of explore.nav) add(...n);
  for (const c of changes) add("Changes", `changes/${c.id}.html`, c.title.slice(0, 60), 50);
  const hasReflexion = !!reflexion;
  if (hasReflexion) add("Architecture", "reflexion.html", "Declared vs actual", 15);
  if (agentFiles.length) add("For agents", "agent-files.html", "Agent context files", 50);
  if (Object.keys(evals).length) add("Evaluation", "evals.html", "Evaluations", 50);
  add("Evaluation", "claims.html", "All claims and verdicts", 90);
  const rankOf = (g: string) => { const i = NAV_GROUPS.indexOf(g.split(":")[0].trim()); return (i < 0 ? NAV_GROUPS.length : i) + (g.includes(":") ? 0.5 : 0); };
  const groups = [...new Set(nav.map((n) => n.group))].sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b));

  const upOf = (rel: string) => "../".repeat(rel.split("/").length - 1);
  const shell = (rel: string, current: string, title: string, body: string, ev: CitedMap = {}) => {
    const up = upOf(rel);
    const navHtml = groups.map((g) => `<div class="group">${esc(g)}</div>` + nav.filter((n) => n.group === g).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)).map((n) => `<a href="${up}${n.href}"${n.href === current ? ' aria-current="page"' : ""}>${withCode(n.title)}</a>`).join("")).join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(plainText(title))} · ${esc(atlas.config.name)} atlas</title><link rel="stylesheet" href="${up}assets/kit.css"><link rel="stylesheet" href="${up}assets/site.css"><link rel="stylesheet" href="${up}assets/diagram.css"></head>
<body><div data-mount="menu"></div><div class="shell"><nav class="side" aria-label="Atlas"><div class="brand">${esc(atlas.config.name)} atlas</div><div class="meta">${short}${atlas.config.repoUrl ? ` · <a href="${esc(link.commit(head))}">commit</a>` : ""}</div>${navHtml}
<div class="theme" data-mount="theme"></div></nav>
<main>${body}</main></div>
${island(ev, "ev")}<script src="${up}assets/site.js"></script></body></html>`;
  };
  const files: [string, string][] = [];
  const write = (rel: string, html: string) => void files.push([rel, html]);

  const evidencePayload = (ev: CitedMap, p: string, a: number, b: number, claimText: string) => {
    const k = `${p}#L${a}-L${b}`;
    if (!ev[k]) {
      const L = (lines(p) ?? []).slice(a - 1, b);
      ev[k] = { path: p, start: a, end: b, lines: L.slice(0, MAX_LINES), cut: Math.max(0, L.length - MAX_LINES), gh: link.file(p, a, b), claims: [], sha: "" };
    }
    if (claimText && ev[k].claims.length < 3 && !ev[k].claims.includes(claimText)) ev[k].claims.push(claimText);
    return k;
  };
  const cite: CiteChip = (ev, { path: p, start, end, sha256 }, claimText) => {
    const k = evidencePayload(ev, p, start, end, claimText);
    if (sha256) ev[k].sha = sha256;
    return chip(k, ev[k].gh, p, start, end);
  };
  const citeHtml = (ev: CitedMap, m: (string | null | undefined)[], claim?: Pick<Claim, "claim"> & Partial<Claim>) => {
    if (m[4]) return commitChip(link.commit(m[4]), m[4]);
    const { path: p, start: a, end: b } = citedRange(m);
    const text = (claim?.claim ?? "").replace(/`|\*\*/g, "").replace(/\[\[([^\]]+)\]\]/g, (_, x: string) => bySlug.get(x)?.title ?? x);
    const short = text.length > 280 ? text.slice(0, 260).replace(/\s+\S*$/, "") + " …" : text;
    const e = claim?.evidence?.find((x) => "path" in x && x.path === p && x.start === a && x.end === b);
    return cite(ev, { path: p, start: a, end: b, sha256: e && "sha256" in e ? e.sha256 : undefined }, short);
  };
  const badge = (c: Claim | null | undefined) => {
    const a = c && auditOf.get(c.id);
    return a ? `<span class="badge ${esc(a.verdict)}" title="${esc(`${a.verdict}${a.note ? ` — ${a.note}` : ""} (${a.by})`)}">${esc(a.verdict)}</span>` : "";
  };

  const embed = (kind: string, arg: string, caption: string, rel: string, ev: CitedMap) => {
    const up = upOf(rel);
    if (kind === "view" && diagrams.has(arg)) { const { d, laid } = diagrams.get(arg)!; return diagramFigure(d.title, drawn(`view-${arg}`, d.title, laid, ev), caption || d.caption || ""); }
    if (kind === "view") return `<iframe class="view" src="${up}views/${esc(arg)}.html" title="${esc(caption || arg)}" loading="lazy"></iframe>${caption ? `<p class="ui-caption">${esc(caption)}</p>` : ""}`;
    if (kind === "walkthrough") return walkthroughFigure(arg, caption, up, ev);
    if (kind === "model") return modelFigure(arg, caption, up);
    if (kind === "chart") return chart(arg, facts, caption);
    if (kind === "eval") return evalTable(evals[arg], arg);
    if (kind === "agentfile") return agentDiff(arg);
    return explore.embed(arg, caption, up, (p, a, b) => { const k = evidencePayload(ev, p, a, b, ""); return [k, ev[k]]; }, lines);
  };
  const walkthroughFigure = (id: string, caption: string, up: string, ev: CitedMap) => {
    const w = walkthroughs.find((w) => w.id === id);
    if (!w) return `<p class="marker">missing walkthrough ${esc(id)}</p>`;
    return diagramFigure(w.spec.title, drawn(`wt-${id}`, w.spec.title, w.laid, ev), caption || w.spec.label || id, ` <a href="${up}walkthroughs/${esc(id)}.html">Step through the code</a>`);
  };
  const drawn = (id: string, title: string, laid: Laid<Ref>, ev: CitedMap) => drawFigure(id, title, laid, (r) => evidencePayload(ev, r.path, r.start, r.end, r.text));
  const diagramFigure = (title: string, svg: string, caption: string, more = "") =>
    figure(svg, `${withCode(caption.replace(/([^.])$/, "$1."))}${caption ? " " : ""}Select an arrow or box for the code behind it.${more}`, title);
  const agentDiff = (rel: string) => {
    const draft = drafts.get(rel);
    if (draft == null) return `<p class="marker">missing agent file ${esc(rel)}</p>`;
    const orig = lines(rel)?.join("\n");
    if (orig == null) return `<div class="diff"><table><thead><tr><td colspan="2">${esc(rel)} — new file, ${draft.split("\n").length} lines, ${(Buffer.byteLength(draft) / 1024).toFixed(1)} KB</td></tr></thead><tbody>${draft.split("\n").map((l, i) => `<tr class="add"><td class="n">${i + 1}</td><td class="r">${esc(l)}</td></tr>`).join("")}</tbody></table></div>`;
    const parts = diffLines(orig, draft);
    let ln = 0, rn = 0;
    const rows: string[] = [];
    for (const p of parts) {
      const ls = p.value.replace(/\n$/, "").split("\n");
      for (const l of ls) {
        if (p.added) rows.push(`<tr class="add"><td class="n"></td><td class="l"></td><td class="n">${++rn}</td><td class="r">${esc(l)}</td></tr>`);
        else if (p.removed) rows.push(`<tr class="del"><td class="n">${++ln}</td><td class="l">${esc(l)}</td><td class="n"></td><td class="r"></td></tr>`);
        else rows.push(`<tr><td class="n">${++ln}</td><td class="l">${esc(l)}</td><td class="n">${++rn}</td><td class="r">${esc(l)}</td></tr>`);
      }
    }
    return `<div class="diff"><table><colgroup><col style="width:40px"><col><col style="width:40px"><col></colgroup><thead><tr><td colspan="2">${esc(rel)} in the repo: ${orig.split("\n").length} lines, ${(Buffer.byteLength(orig) / 1024).toFixed(1)} KB</td><td colspan="2">Draft: ${draft.split("\n").length} lines, ${(Buffer.byteLength(draft) / 1024).toFixed(1)} KB</td></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  };

  const renderMarkdown = (md: string, rel: string, slug: string) => {
    const ev: CitedMap = {};
    let n = 0;
    const body = markdownLines(md).map(({ line, prose }) => {
      if (!prose) return line;
      line = line.replace(EMBED_RE, (_, cap: string, kind: string, arg: string) => `\n\n<div class="embed">${embed(kind, arg, cap, rel, ev)}</div>\n\n`);
      const groupsInLine = citationGroups(line);
      if (groupsInLine.length) {
        let outLine = "", pos = 0;
        for (const g of groupsInLine) {
          const c = slug ? claimById.get(`${slug}#${++n}`) : null;
          outLine += line.slice(pos, g.index);
          outLine += g.items.map((m) => citeHtml(ev, m, c ?? { claim: g.claim })).join(" ") + (c ? " " + badge(c) : "");
          pos = g.end;
        }
        line = outLine + line.slice(pos);
      }
      return line
        .replace(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g, (_, s: string) => `[${(bySlug.get(s)?.title ?? s).replace(/[[\]]/g, "")}](${upOf(rel)}${s}.html)`)
        .replace(/\b(UNVERIFIED|INFERRED):/g, '<span class="marker">$1</span>');
    }).join("\n");
    return { html: marked.parse(body) as string, ev };
  };

  for (const p of pages) {
    const rel = `${p.slug === "index" ? "home-page" : p.slug}.html`;
    const { html, ev } = renderMarkdown(p.body, rel, p.slug);
    const own = claims.filter((c) => c.page === p.slug);
    const audited = pageAudits(p.slug);
    const meta = `<div class="pagemeta"><span>${own.length} claims</span>${audited.length ? `<span>${describeAudits(audited)}</span><span data-mount="badges"></span>` : ""}${refresh ? `<span>${refresh.stale.filter((s) => s.page === p.slug).length} stale at ${refresh.to.slice(0, 8)}</span>` : ""}<span>commit ${short}</span></div>`;
    write(rel, shell(rel, rel, p.title, `<article class="prose">${own.length ? meta : ""}${html}</article>`, ev));
  }

  for (const w of walkthroughs) {
    const s = w.spec;
    const snippet = ({ path, lines: spans }: WalkthroughNode["code"][number]) => {
      const parts = spans.map(([a, b]) => (lines(path) ?? []).slice(a - 1, b ?? a).map((l, i) => [a + i, l.replace(/\t/g, "  ")] as const));
      const flat = parts.flat().map(([, l]) => l);
      const indent = Math.min(...flat.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length), 99);
      const rows: ([number, string] | null)[] = [];
      parts.forEach((p, i) => { if (i) rows.push(null); for (const [n, l] of p) rows.push([n, l.slice(indent === 99 ? 0 : indent)]); });
      const a = spans[0][0], b = spans.at(-1)![1] ?? a;
      return { ref: `${path}:${a}${b !== a ? `-${b}` : ""}`, rows, gh: link.file(path, a, b) };
    };
    const node = (n: WalkthroughNode) => ({ id: n.id, label: n.label, sub: n.sub, code: n.code.map(snippet), text: n.text, boundary: n.boundary });
    const steps = s.steps.map((st) => ({ ...node(st), out: st.out, branches: st.branches.map(node) }));
    const count = steps.length + steps.reduce((n, st) => n + st.branches.length, 0);
    const data: WalkthroughSpec = { title: s.title, sub: s.sub, background: s.background, intuition: s.intuition, omits: s.omits, steps, quiz: s.quiz };
    const audited = pageAudits(`walkthrough/${w.id}`);
    const footer = `<p class="ui-caption" style="margin-top: 16px">Snippets are read from ${esc(atlas.config.name)} at <code>${short}</code>, and each of the ${count} boxes is checked against its lines by <code>atlas check</code>.${audited.length ? ` Verifier audits: ${describeAudits(audited)}.` : ""}</p>`;
    const rel = `walkthroughs/${w.id}.html`;
    write(rel, shell(rel, rel, s.label ?? s.title, `<link rel="stylesheet" href="../assets/walkthrough.css"><h1>${withCode(s.label ?? s.title)}</h1><div class="wt"><div data-mount="walkthrough"></div>${footer}</div>${island(data, "wt-data")}`));
  }

  for (const { rel: name, text: html } of views) {
    const full = /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="../assets/kit.css"><style>body{padding:2px 2px 8px;background:transparent}</style></head><body>${html}<script src="../assets/kit.js"></script></body></html>`;
    write(`views/${path.posix.basename(name)}`, full);
  }

  if (modelViews.length || viewerOk) {
    const body = `<article class="prose"><h1>Architecture model</h1><p>One LikeC4 model, many views. Every element and relationship cites the code that backs it: the viewer links to it, except for deployment relations, whose citations are under <a href="claims.html">All claims and verdicts</a>. Containers come from the atlas's configuration, and components and their dependencies are generated${atlas.config.model?.componentsFrom === "units" ? " from the services, layers and entry points the code declares, grouped by folder" : " from the import graph"}; people, external systems, stores and deployment are hand-owned.</p>
${modelViews.filter((v) => v.id !== "index").map((v) => `<h2>${esc(v.title)}</h2>${v.description ? `<p>${esc(v.description)}</p>` : ""}${modelFigure(v.id, v.title, "")}`).join("")}
${hasReflexion ? `<p><a href="reflexion.html">Declared vs actual</a> compares the hand-owned relations with the dependencies in the code.</p>` : ""}
${viewerOk ? "" : `<p class="marker">The interactive viewer did not build; see the build log.</p>`}</article>`;
    write("architecture.html", shell("architecture.html", "architecture.html", "Architecture model", body));
  }

  {
    const sum = summary ? marked.parse(summary.replace(/^# .*\n/, "")) as string : "";
    const body = `<article class="prose"><h1>Structure and history</h1><p>Computed by <code>atlas analyze</code> from the import graph and git history; no model wrote any of it.${hasReflexion ? ` <a href="reflexion.html">Declared vs actual</a> checks the architecture model against these dependencies.` : ""}</p>
${CHARTS.map((k) => `<h2>${CHART_VIEWS[k].title}</h2>${chart(k, facts)}`).join("")}<h2>Ask the graph</h2>${explore.factsLinks}<h2>Summary</h2>${sum}</article>`;
    write("facts.html", shell("facts.html", "facts.html", "Structure and history", body));
  }

  if (rules) {
    const { body, ev } = invariantsPage(rules, { render: (md: string) => renderMarkdown(md, "invariants.html", "invariants"), cite });
    write("invariants.html", shell("invariants.html", "invariants.html", "Invariants", body, ev));
  }

  if (reflexion) { const { body, ev } = reflexionPage(reflexion, cite); write("reflexion.html", shell("reflexion.html", "reflexion.html", "Reflexion", body, ev)); }

  for (const c of changes) {
    const { body, ev } = c.page;
    const rel = `changes/${c.id}.html`;
    write(rel, shell(rel, rel, c.title, `<link rel="stylesheet" href="../assets/change.css">${body}`, ev));
  }

  if (agentFiles.length) {
    const body = `<article class="prose"><h1>Agent context files</h1><p>Drafted files for coding agents, compared with what the repository has today. They live in <code>content/agent-files/</code> at the paths they would have in the repo; nothing here is applied to the repository.</p>${bySlug.has("agents") ? `<p>Read the rationale on <a href="agents.html">${esc(bySlug.get("agents")!.title)}</a>.</p>` : ""}
${agentFiles.map((f) => `<h2>${code(f)}</h2>${agentDiff(f)}`).join("")}</article>`;
    write("agent-files.html", shell("agent-files.html", "agent-files.html", "Agent context files", body));
  }

  if (Object.keys(evals).length) write("evals.html", shell("evals.html", "evals.html", "Evaluations", `<article class="prose"><h1>Evaluations</h1>${Object.entries(evals).map(([k, e]) => `<h2>${esc(e.title ?? k)}</h2>${evalTable(e, k)}`).join("")}</article>`));

  {
    const ev: CitedMap = {};
    const rows = claims.map((c) => {
      const cites = c.evidence.filter((e) => "path" in e).map((e) => cite(ev, e, "")).join(" ");
      const stale = refresh?.stale.some((s) => s.id === c.id);
      const note = auditOf.get(c.id)?.note;
      const embedding = c.kind === "view" && pages.find((p) => pageEmbeds(p.body).some((e) => e.kind === "view" && `view/${e.arg}` === c.page));
      const pageHref = c.kind === "page" || c.kind === "rules" ? `${c.page}.html` : c.kind === "walkthrough" ? `walkthroughs/${c.page.split("/")[1]}.html` : c.kind === "model" ? "architecture.html" : embedding ? `${embedding.slug}.html` : null;
      return `<tr><td>${pageHref ? `<a href="${pageHref}">${esc(c.id)}</a>` : esc(c.id)}</td><td>${esc(c.claim.slice(0, 300))}${note ? `<div class="ui-caption">${esc(note)}</div>` : ""}</td><td>${cites}</td><td>${badge(c)}${stale ? ' <span class="marker">stale</span>' : ""}</td></tr>`;
    }).join("");
    const cited = claims.filter((c) => c.evidence.length).length;
    const body = `<article class="prose" style="max-width:none"><h1>All claims and verdicts</h1>
<div class="stats"><div class="stat"><div class="v">${cited}</div><div class="l">cited claims</div></div><div class="stat"><div class="v">${claims.length - cited}</div><div class="l">uncited claims</div></div>${VERDICTS.map((v) => `<div class="stat"><div class="v">${allAudits.verdicts[v]}</div><div class="l">audited ${v}</div></div>`).join("")}${refresh ? `<div class="stat"><div class="v">${refresh.stale.length}</div><div class="l">stale at ${refresh.to.slice(0, 8)}</div></div>` : ""}</div>
<div class="filter" data-mount="filter" data-table="claims-table" data-placeholder="Filter claims"></div>
<table class="claims-table" id="claims-table"><thead><tr><th>Claim</th><th>Text</th><th>Evidence</th><th>Verdict</th></tr></thead><tbody>${rows}</tbody></table></article>`;
    write("claims.html", shell("claims.html", "claims.html", "All claims", body, ev));
  }

  {
    const home = bySlug.get("index") ?? bySlug.get("overview");
    let intro = "", ev: CitedMap = {};
    if (home) ({ html: intro, ev } = renderMarkdown(home.body, "index.html", home.slug));
    const card = (href: string, t: string, s: string) => `<a class="card" href="${href}"><span class="t">${withCode(t)}</span><span class="s">${withCode(s)}</span></a>`;
    const sections = [
      ...pages.filter((p) => p !== home && p.meta.featured).map((p) => card(`${p.slug}.html`, p.meta.navTitle ?? p.title, p.meta.summary ?? p.group)),
      ...walkthroughs.map((w) => card(`walkthroughs/${w.id}.html`, w.spec.label ?? w.id, w.spec.title)),
      ...(modelViews.length ? [card("architecture.html", "Architecture model", `${modelViews.length} views, every item with evidence`)] : []),
      card("facts.html", "Structure and history", "Hotspots, co-change coupling, clusters vs folders"),
      ...(rules ? [card("invariants.html", "Invariants", `${plural(rules.summary.rules, "architecture rule")}: ${describeRules(rules.summary)}`)] : []),
      ...(hasReflexion ? [card("reflexion.html", "Declared vs actual", "The architecture model checked against the dependencies in the code")] : []),
      ...explore.cards(card),
      ...(pages.some((p) => p.kind === "wiki") ? [card(`${pages.find((p) => p.kind === "wiki")!.slug}.html`, "Wiki", `${pages.filter((p) => p.kind === "wiki").length} pages, one per subsystem`)] : []),
      ...(agentFiles.length ? [card("agent-files.html", "Agent context files", `${agentFiles.length} drafted files, diffed against the repo`)] : []),
      card("claims.html", "Claims and verdicts", `${claims.length} claims${audits.length ? `, ${audits.length} audited` : ""}`),
    ];
    const shape = modelViews.find((v) => v.id === "containers");
    const flows = [...walkthroughs].sort((a, b) => (a.spec.order ?? 100) - (b.spec.order ?? 100) || (a.spec.label ?? a.id).localeCompare(b.spec.label ?? b.id));
    const pictures = [
      shape ? `<h2>The system</h2>${modelFigure(shape.id, shape.title, "")}` : "",
      flows.length ? `<h2>How work moves through it</h2>${flows.map((w) => walkthroughFigure(w.id, "", "", ev)).join("")}` : "",
      changes.length ? `<h2>Recent changes</h2><div class="cards">${changes.slice(-6).reverse().map((c) => card(`changes/${c.id}.html`, c.title, c.headline)).join("")}</div>` : "",
    ].join("");
    const trust = `<p class="ui-caption">${claims.length} claims checked against commit <code>${short}</code>${audits.length ? `; ${describeAudits(audits)}` : ""}${refresh ? `; ${refresh.stale.length} stale at ${refresh.to.slice(0, 8)}` : ""}.</p>`;
    const body = `<article class="prose" style="max-width:none">${home ? "" : `<h1>${esc(atlas.config.name)} atlas</h1>`}${intro ? `<div style="max-width:76ch">${intro}</div>` : ""}${pictures}<h2>Explore</h2><div class="cards">${sections.join("")}</div>${trust}</article>`;
    write("index.html", shell("index.html", "index.html", "Home", body, ev));
  }
  return { files, shell, counts: { pages: pages.length, walkthroughs: walkthroughs.length, views: views.length + diagrams.size, viewer: viewerOk, claims: claims.length } };
}

type ChartView = { title: string; render: (f: ChartFacts, cap: (t: string) => string) => string };
const CHART_VIEWS: Record<Chart, ChartView> = {
  hotspots: { title: "Change hotspots", render: (f, cap) => bars(f.hot.slice(0, 15).map((h) => ({ label: h.entity, value: h.revisions, ctx: h.with_test > h.revisions / 2 })), (v) => `${v} revisions`) + cap(`Revisions per file over ${f.gs.months} months (${f.gs.commits} commits). Gray: more than half of those changes came with the file's tests.`) },
  coupling: { title: "Files that change together", render: (f, cap) => bars(f.coup.slice(0, 15).map((c) => ({ label: `${c.entity} ↔ ${c.coupled}`, value: c.degree, ctx: c.imports })), (v) => `${v}%`) + cap(`Share of commits that change both files. Blue: no import between them (hidden coupling); gray: they import each other.`) },
  clusters: { title: "Import clusters vs modules", render: (f, cap) => {
    const imports = f.clusters && clustered(f.clusters.imports), combined = f.clusters && clustered(f.clusters.combined);
    if (!imports) return `<p class="ui-muted">No clusters (install uv to run the clustering step).</p>`;
    const split = imports.split_modules.slice(0, 12);
    return `<p>Leiden clusters on the import graph agree with the module layout at ARI <b>${imports.ari_vs_modules}</b> (1 = identical). With co-change added: ARI ${combined?.ari_vs_modules ?? "n/a"}.</p>` + bars(split.map((s) => ({ label: s.module, value: s.clusters })), (v) => `${v} clusters`) + cap("Modules whose files fall into more than one import cluster: the layout and the dependencies disagree here.");
  } },
  modules: { title: "Module sizes", render: (f, cap) => bars(Object.entries(f.modules).filter(([, m]) => m.files).sort((a, b) => b[1].loc - a[1].loc).slice(0, 20).map(([k, m]) => ({ label: k, value: m.loc })), (v) => `${v} lines`) + cap("Non-test lines per module.") },
};
function chart(kind: string, f: ChartFacts, caption?: string) {
  return Object.hasOwn(CHART_VIEWS, kind) ? CHART_VIEWS[kind as Chart].render(f, (t) => `<p class="ui-caption">${esc(caption || t)}</p>`) : `<p class="marker">unknown chart ${esc(kind)}</p>`;
}

function evalTable(e: EvalFile | undefined, name: string) {
  if (!e) return `<p class="marker">missing eval ${esc(name)}</p>`;
  const cols = e.columns ?? Object.keys(e.rows[0] ?? {});
  const cell = (r: EvalFile["rows"][number], i: number) => (Array.isArray(r) ? r[i] : (r as Readonly<Record<string, unknown>>)[cols[i]]) ?? "";
  return `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${e.rows.map((r) => `<tr>${cols.map((_, i) => `<td>${esc(cell(r, i))}</td>`).join("")}</tr>`).join("")}</tbody></table>${e.notes ? `<p class="ui-caption">${esc(e.notes)}</p>` : ""}`;
}

function modelLinks(model: any, link: ReturnType<typeof linker>) {
  const extend = (target: string, item: any) => {
    const links = [...String(item.metadata?.evidence ?? "").matchAll(CITE_RE)].flatMap((m) => (m[1] ? [citedRange(m)] : [])).map((r) => `    link ${link.file(r.path, r.start, r.end)} '${q(citation(r.path, r.start, r.end).slice(1, -1))}'`);
    return links.length ? [`  extend ${target} {`, ...links, "  }"] : [];
  };
  return [
    "model {",
    ...Object.entries<any>(model.elements ?? {}).flatMap(([id, e]) => extend(id, e)),
    ...Object.values<any>(model.relations ?? {}).flatMap((r) => extend(`${r.source.model} ${r.kind ? `-[${r.kind}]->` : "->"} ${r.target.model}${r.title ? ` '${q(r.title)}'` : ""}`, r)),
    "}",
    "deployment {",
    ...Object.entries<any>(model.deployments?.elements ?? {}).flatMap(([id, e]) => extend(id, e)),
    "}",
    "",
  ].join("\n");
}

const diagramGraph = (d: ParsedDiagram): Graph<Ref> => ({
  boxes: d.nodes.map((n) => ({ id: n.id, title: n.label, sub: n.sub, paint: themedBox(n.highlight), ref: n.ref && { ...n.ref, text: n.label } })),
  arrows: d.edges.map((e) => ({ from: e.from, to: e.to, label: e.label, line: e.dashed ? "dashed" : "solid", color: themedLine(e.highlight), ref: e.ref && { ...e.ref, text: e.label } })),
});

const walkthroughGraph = (w: typeof WalkthroughFile.Type): Graph<Ref> => {
  const arrows = w.steps.map((st) => {
    const [{ path, lines: [[start, end = start]] }] = st.code;
    return { from: st.from, to: st.to, label: st.label, line: st.boundary ? "dashed" as const : "solid" as const, ref: { path, start, end, text: st.label } };
  });
  return { boxes: walkthroughLanes(w).map((id) => ({ id, title: id, paint: themedBox() })), arrows };
};
