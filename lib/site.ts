// `atlas build`: renders everything under content/ plus facts/ into build/site, a static site.
//
// Markdown extensions (in content/pages/**/*.md):
//   ⟦path#L10-L20⟧, commit:<sha>   citation chips; hover shows the cited lines, click pins them
//   [[slug]]                        link to another page (title filled in)
//   ![caption](view:name)           draws the checked diagram content/views/name.json inline, or
//                                   embeds content/views/name.html in a sized iframe
//   ![caption](walkthrough:id)      card linking a walkthrough
//   ![caption](chart:hotspots|coupling|clusters|modules)   chart computed from facts/
//   ![caption](model:viewId)        that LikeC4 view drawn inline, with a link to the full viewer
//   ![caption](eval:name)           table from content/evals/name.json
//   ![caption](agentfile:path)      diff of a drafted agent file against the target repo
//   ![caption](query:who-provides?thing=X)   one `atlas query` answer, pinned (see explore.ts)
//   UNVERIFIED: / INFERRED:         rendered as markers
// content/rules.md becomes the Invariants page, with each rule's verdict from build/rules.json.
// Audit verdicts from content/audits/*.jsonl appear as badges after the claim they judge.
import path from "node:path";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { marked } from "marked";
import { diffLines } from "diff";
import { ROOT, esc, linker, type CitedMap } from "./util.ts";
import { copyFile, exists, listFiles, makeDirectory, readDirectory, readJSON, readJSONL, readText, remove, renderUntilLinesLoaded, revReader, run, writeText, type Atlas } from "./io.ts";
import type { Reflexion } from "./reflexion.ts";
import type { Claim, Evidence } from "./check.ts";
import type { Change } from "./diff.ts";
import type { Modules } from "./facts.ts";
import type { RulesResult } from "./rules.ts";
import { citationGroups, loadDiagrams, loadPages, type Page, type parseDiagram } from "./content.ts";
import { loadFacts } from "./query.ts";
import { invariantsPage } from "./rules.ts";
import { exploreSite } from "./explore.ts";
import { reflexionPage } from "./reflexion-site.ts";
import { CHANGE_CSS, changePage } from "./diff-site.ts";
import { siteScript } from "./site-script.ts";

const MAX_LINES = 160;
const MIN_VIEW_SCALE = 0.5;

type Span = [number, number];
interface WtNode { id: string; label: string; sub?: string; path: string; lines: Span[]; text: string; out?: string; boundary?: { kind: string; note: string } }
interface WtSpec {
  label?: string; navTitle?: string; order?: number; title: string; sub: string; background?: [string, string][]; intuition?: string[]; omits: string; default?: string;
  steps: (WtNode & { branches?: WtNode[] })[]; quiz?: { q: string; options: string[]; answer: number; why: string; node: string }[];
}
interface EvalSpec { title?: string; columns?: string[]; rows?: (unknown[] | Record<string, unknown>)[]; notes?: string }
interface ChartFacts { hot: any[]; coup: any[]; clusters: any; modules: Modules; gs: { months: number; commits: number } | null }
interface ModelView { id: string; title: string; description: string; width: number | undefined; dynamic: boolean }
interface NavItem { group: string; href: string; title: string; order: number }

const LIKEC4_ENV = { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined };

export const buildSite = (atlas: Atlas, { model = true } = {}) =>
  Effect.gen(function* () {
    const out = atlas.build("site");
    yield* remove(out);
    yield* makeDirectory(path.join(out, "assets"));
    for (const f of yield* readDirectory(path.join(ROOT, "site/assets"))) yield* copyFile(path.join(ROOT, "site/assets", f), path.join(out, "assets", f));
    yield* writeText(path.join(out, "assets", "site.js"), siteScript());

    const head = (yield* readText(atlas.facts("head.txt"))).trim();
    const read = revReader(atlas.git, head);
    const texts = (dir: string, ext?: string) => Effect.flatMap(listFiles(dir, ext), (files) => Effect.forEach(files, (f) => Effect.map(readText(f), (text) => ({ rel: path.relative(dir, f).replace(/\\/g, "/"), text }))));
    const mdir = atlas.content("model");
    const hasModel = model && (yield* listFiles(mdir, ".c4")).length > 0;
    const likec4 = (args: string[], failure: string) =>
      hasModel ? Effect.gen(function* () {
        const r = yield* run(path.join(ROOT, "node_modules/.bin/likec4"), args, { env: LIKEC4_ENV });
        if (r.code !== 0) yield* Console.error(`atlas: ${failure}\n` + (r.stderr || r.stdout).slice(-800));
        return r.code === 0;
      }) : Effect.succeed(false);
    const changes = ((yield* Effect.forEach(yield* listFiles(atlas.facts("changes"), ".json"), (f) => readJSON(f))) as Change[]).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    const input: SiteInput = {
      head,
      explore: exploreSite(atlas, yield* loadFacts(atlas), head),
      claims: yield* readJSONL(atlas.build("claims.jsonl")),
      refresh: yield* readJSON(atlas.build("refresh.json"), null),
      pages: yield* loadPages(atlas),
      walkthroughs: (yield* texts(atlas.content("walkthroughs"), ".json")).map((w) => ({ id: path.posix.basename(w.rel, ".json"), spec: JSON.parse(w.text) })),
      views: yield* texts(atlas.content("views"), ".html"),
      diagrams: new Map((yield* loadDiagrams(atlas)).filter((d) => d.spec).map((d) => [d.name, d])),
      evals: Object.fromEntries((yield* texts(atlas.content("evals"), ".json")).map((e) => [path.posix.basename(e.rel, ".json"), JSON.parse(e.text)])),
      agentFiles: new Map((yield* texts(atlas.content("agent-files"))).map((a) => [a.rel, a.text])),
      facts: { hot: yield* readJSON(atlas.facts("hotspots.json"), []), coup: yield* readJSON(atlas.facts("coupling.json"), []), clusters: yield* readJSON(atlas.facts("clusters.json"), null), modules: yield* readJSON(atlas.facts("modules.json"), {}), gs: yield* readJSON(atlas.facts("git-summary.json"), null) },
      likec4Model: yield* readJSON(atlas.build("likec4-model.json"), null),
      viewerOk: yield* likec4(["build", mdir, "-o", path.join(out, "model"), "--base", "./", "--use-hash-history", "--title", `${atlas.config.name} architecture`], "likec4 build failed; the model page will list views without the viewer"),
      inlineOk: yield* likec4(["gen", "webcomponent", mdir, "-o", path.join(out, "assets", "likec4-views.js")], "likec4 gen webcomponent failed; model views render as links"),
      rules: yield* readJSON(atlas.build("rules.json"), null),
      changes: yield* Effect.forEach(changes, (c) => Effect.map(changePage(atlas, c), (page) => ({ ...c, page }))),
      reflexion: yield* readJSON(atlas.build("reflexion.json"), null),
      summary: (yield* exists(atlas.facts("SUMMARY.md"))) ? yield* readText(atlas.facts("SUMMARY.md")) : "",
    };
    const site = yield* renderUntilLinesLoaded(read, (lines) => renderSite(atlas, input, lines));
    yield* Effect.forEach(site.files, ([rel, html]) => writeText(path.join(out, rel), html), { concurrency: 16, discard: true });
    yield* input.explore.write(site.shell, read, out);
    return { out, ...site.counts };
  });

interface SiteInput {
  head: string; explore: ReturnType<typeof exploreSite>; claims: Claim[]; refresh: any; pages: Page[]; walkthroughs: { id: string; spec: WtSpec }[];
  views: { rel: string; text: string }[]; diagrams: Map<string, ReturnType<typeof parseDiagram>>; evals: Record<string, EvalSpec>; agentFiles: Map<string, string>;
  facts: ChartFacts; likec4Model: any; viewerOk: boolean; inlineOk: boolean; rules: RulesResult | null; changes: (Change & { page: { body: string; ev: CitedMap } })[];
  reflexion: Reflexion | null; summary: string;
}

function renderSite(atlas: Atlas, { head, explore, claims, refresh, pages, walkthroughs, views, diagrams, evals, agentFiles: drafts, facts, likec4Model: lm, viewerOk, inlineOk, rules, changes, reflexion, summary }: SiteInput, lines: (p: string) => string[] | null) {
  const short = head.slice(0, 8);
  const link = linker(atlas.config, head);
  const claimById = new Map(claims.map((c) => [c.id, c]));
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const agentFiles = [...drafts.keys()];
  const verdicts = claims.reduce((a: Record<string, number>, c) => (c.audit ? ((a[c.audit.verdict] = (a[c.audit.verdict] ?? 0) + 1), a) : a), {});

  // --- Model viewer --------------------------------------------------------------------------
  let modelViews: ModelView[] = [];
  if (lm?.views) modelViews = Object.values(lm.views as Record<string, any>).map((v) => ({ id: v.id, title: v.title ?? v.id, description: v.description?.txt ?? v.description ?? "", width: v.bounds?.width, dynamic: v._type === "dynamic" }));
  const viewerHref = (id: string) => (viewerOk ? `model/index.html#/view/${encodeURIComponent(id)}/` : "#");
  const modelFigure = (id: string, caption: string, up: string) => {
    const v = modelViews.find((v) => v.id === id);
    const open = viewerOk ? ` <a href="${up}${viewerHref(id)}">Open in the viewer</a>` : "";
    if (!inlineOk) return `<div class="cards"><a class="card" href="${up}${viewerHref(id)}"><span class="t">${esc(caption || v?.title || id)}</span><span class="s">${esc(v?.description || "Open in the interactive model viewer")}</span></a></div>`;
    return `<figure class="model-view"${v?.width ? ` style="max-width:${Math.ceil(v.width)}px"` : ""}><div class="scroll"><likec4-view view-id="${esc(id)}" browser="true"${v?.width ? ` style="min-width:${Math.ceil(v.width * MIN_VIEW_SCALE)}px"` : ""}></likec4-view></div><figcaption class="ui-caption">${esc(caption || v?.title || id)}.${open}</figcaption></figure>`;
  };

  // --- Navigation ----------------------------------------------------------------------------
  const nav: NavItem[] = [];
  const add = (group: string, href: string, title: string, order = 100) => nav.push({ group, href, title, order });
  add("Start", "index.html", "Home", 0);
  for (const p of pages) if (p.slug !== "index") add(p.group, `${p.slug}.html`, p.meta.navTitle ?? p.title, p.order);
  for (const w of walkthroughs) add("Flows", `walkthroughs/${w.id}.html`, w.spec.navTitle ?? w.spec.label ?? w.id, w.spec.order ?? 100);
  if (modelViews.length || viewerOk) add("Architecture", "architecture.html", "Architecture model", 10);
  add("Architecture", "facts.html", "Structure and history", 20);
  if (rules) add("Architecture", "invariants.html", "Invariants", 30);
  for (const n of explore.nav) add(...n);
  for (const c of changes) add("Changes", `changes/${c.id}.html`, c.subject.slice(0, 60), 50);
  const hasReflexion = !!reflexion;
  if (hasReflexion) add("Architecture", "reflexion.html", "Declared vs actual", 15);
  if (agentFiles.length) add("For agents", "agent-files.html", "Agent context files", 50);
  if (Object.keys(evals).length) add("Evaluation", "evals.html", "Evaluations", 50);
  add("Evaluation", "claims.html", "All claims and verdicts", 90);
  const GROUPS = ["Start", "Changes", "Guide", "Flows", "Architecture", "Wiki", "Decisions", "For agents", "Evaluation", "Notes"];
  // Known groups in a fixed order; "Wiki: server core" style subgroups sort right after their parent.
  const rankOf = (g: string) => { const i = GROUPS.indexOf(g.split(":")[0].trim()); return (i < 0 ? GROUPS.length : i) + (g.includes(":") ? 0.5 : 0); };
  const groups = [...new Set(nav.map((n) => n.group))].sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b));

  const shell = (rel: string, current: string, title: string, body: string, ev: CitedMap = {}) => {
    const up = rel.split("/").length > 1 ? "../".repeat(rel.split("/").length - 1) : "";
    const navHtml = groups.map((g) => `<div class="group">${esc(g)}</div>` + nav.filter((n) => n.group === g).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)).map((n) => `<a href="${up}${n.href}"${n.href === current ? ' aria-current="page"' : ""}>${esc(n.title)}</a>`).join("")).join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(atlas.config.name)} atlas</title><link rel="stylesheet" href="${up}assets/kit.css"><link rel="stylesheet" href="${up}assets/site.css"></head>
<body><div data-mount="menu"></div><div class="shell"><nav class="side" aria-label="Atlas"><div class="brand">${esc(atlas.config.name)} atlas</div><div class="meta">${short}${atlas.config.repoUrl ? ` · <a href="${esc(link.commit(head))}">commit</a>` : ""}</div>${navHtml}
<div class="theme" data-mount="theme"></div></nav>
<main>${body}</main></div>
<script type="application/json" id="ev">${JSON.stringify(ev).replace(/</g, "\\u003c")}</script><script src="${up}assets/kit.js"></script><script src="${up}assets/site.js"></script>${body.includes("<likec4-view") ? `<script src="${up}assets/likec4-views.js"></script>` : ""}</body></html>`;
  };
  const files: [string, string][] = [];
  const write = (rel: string, html: string) => void files.push([rel, html]);

  // --- Citations -----------------------------------------------------------------------------
  const evidencePayload = (ev: CitedMap, p: string, a: number, b: number, claimText: string) => {
    const k = `${p}#L${a}-L${b}`;
    if (!ev[k]) {
      const L = (lines(p) ?? []).slice(a - 1, b);
      ev[k] = { path: p, start: a, end: b, lines: L.slice(0, MAX_LINES), cut: Math.max(0, L.length - MAX_LINES), gh: link.file(p, a, b), claims: [], sha: "" };
    }
    if (claimText && ev[k].claims.length < 3 && !ev[k].claims.includes(claimText)) ev[k].claims.push(claimText);
    return k;
  };
  const citeHtml = (ev: CitedMap, m: (string | null | undefined)[], claim?: Pick<Claim, "claim"> & Partial<Claim>, cls = "") => {
    if (m[4]) return `<a class="commit" href="${esc(link.commit(m[4]))}" target="_blank" rel="noopener">${m[4].slice(0, 8)}</a>`;
    const p = m[1]!.trim(), a = +m[2]!, b = +(m[3] ?? m[2]!);
    const text = (claim?.claim ?? "").replace(/`|\*\*/g, "").replace(/\[\[([^\]]+)\]\]/g, (_, x: string) => bySlug.get(x)?.title ?? x);
    const short = text.length > 280 ? text.slice(0, 260).replace(/\s+\S*$/, "") + " …" : text;
    const k = evidencePayload(ev, p, a, b, short);
    const e = claim && claim.evidence?.find?.((x) => x.path === p && "start" in x && x.start === a && x.end === b);
    if (e && "sha256" in e && e.sha256) ev[k].sha = e.sha256;
    return `<a class="cite${cls}" tabindex="0" href="${esc(ev[k].gh)}" data-k="${esc(k)}">${esc(path.posix.basename(p))}#L${a}${b !== a ? `-L${b}` : ""}</a>`;
  };
  const badge = (c: Claim | null | undefined) => (c?.audit ? `<span class="badge ${esc(c.audit.verdict)}" title="${esc(`${c.audit.verdict}${c.audit.fixed ? " (fixed)" : ""} — ${c.audit.note ?? ""} (${c.audit.by})`)}">${esc(c.audit.verdict)}${c.audit.fixed ? " · fixed" : ""}</span>` : "");

  // --- Embeds --------------------------------------------------------------------------------
  const up0 = (rel: string) => (rel.split("/").length > 1 ? "../".repeat(rel.split("/").length - 1) : "");
  const embed = (kind: string, arg: string, caption: string, rel: string, ev: CitedMap) => {
    const up = up0(rel);
    if (kind === "view" && diagrams.has(arg)) return diagramFigure(diagrams.get(arg)!, caption, ev);
    if (kind === "view") return `<iframe class="view" src="${up}views/${esc(arg)}.html" title="${esc(caption || arg)}" loading="lazy"></iframe>${caption ? `<p class="ui-caption">${esc(caption)}</p>` : ""}`;
    if (kind === "walkthrough") { const w = walkthroughs.find((w) => w.id === arg); return `<div class="cards"><a class="card" href="${up}walkthroughs/${esc(arg)}.html"><span class="t">${esc(caption || w?.spec.label || arg)}</span><span class="s">${esc(w?.spec.title ?? "missing walkthrough")}</span></a></div>`; }
    if (kind === "model") return modelFigure(arg, caption, up);
    if (kind === "chart") return chart(arg, facts, caption);
    if (kind === "eval") return evalTable(evals[arg], arg);
    if (kind === "agentfile") return agentDiff(arg);
    if (kind === "query") return explore.embed(arg, caption, up, (p, a, b) => { const k = evidencePayload(ev, p, a, b, ""); return [k, ev[k]]; }, lines);
    return `<p class="marker">unknown embed ${esc(kind)}:${esc(arg)}</p>`;
  };
  const diagramFigure = (dg: ReturnType<typeof parseDiagram>, caption: string, ev: CitedMap) => {
    const d = dg.spec;
    const k = (x: { evidence?: string; label?: string }) => { const m = String(x.evidence ?? "").match(/^(.+?)#L(\d+)(?:-L(\d+))?$/); return m ? evidencePayload(ev, m[1], +m[2], +(m[3] ?? m[2]), x.label ?? "") : undefined; };
    const data = { title: d.title, kind: d.kind, nodes: d.nodes.map((n: any) => ({ id: n.id, label: n.label, sub: n.sub, highlight: !!n.highlight, k: k(n) })), edges: d.edges.map((e: any) => ({ from: e.from, to: e.to, label: e.label, highlight: !!e.highlight, dashed: !!e.dashed, k: k(e) })) };
    return `<figure class="diagram"><p class="dg-title">${esc(d.title)}</p><script type="application/json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script><figcaption class="ui-caption">${esc(String(caption || d.caption || "").replace(/([^.])$/, "$1."))}${caption || d.caption ? " " : ""}Select an arrow or box for the code behind it.</figcaption></figure>`;
  };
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

  // --- Markdown pages ------------------------------------------------------------------------
  const renderMarkdown = (md: string, rel: string, slug: string) => {
    const ev: CitedMap = {};
    let n = 0;
    let fence = false;
    const body = md.split("\n").map((line) => {
      if (/^\s*```/.test(line)) { fence = !fence; return line; }
      if (fence) return line;
      line = line.replace(/!\[([^\]]*)\]\((view|walkthrough|model|chart|eval|agentfile|query):([^)\s]+)\)/g, (_, cap: string, kind: string, arg: string) => `\n\n<div class="embed">${embed(kind, arg, cap, rel, ev)}</div>\n\n`);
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
        .replace(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g, (_, s: string) => `[${(bySlug.get(s)?.title ?? s).replace(/[[\]]/g, "")}](${up0(rel)}${s}.html)`)
        .replace(/\b(UNVERIFIED|INFERRED):/g, '<span class="marker">$1</span>');
    }).join("\n");
    return { html: marked.parse(body) as string, ev };
  };

  for (const p of pages) {
    const rel = `${p.slug === "index" ? "home-page" : p.slug}.html`;
    const { html, ev } = renderMarkdown(p.body, rel, p.slug);
    const own = claims.filter((c) => c.page === p.slug);
    const audited = own.filter((c) => c.audit);
    const meta = `<div class="pagemeta"><span>${own.length} claims</span>${audited.length ? `<span>${audited.length} audited: ${["confirmed", "partial", "wrong", "unsupported"].map((v) => `${audited.filter((c) => c.audit!.verdict === v).length} ${v}`).join(", ")}</span><span data-mount="badges"></span>` : ""}${refresh ? `<span>${refresh.stale.filter((s: Claim) => s.page === p.slug).length} stale at ${refresh.to.slice(0, 8)}</span>` : ""}<span>commit ${short}</span></div>`;
    write(rel, shell(rel, rel, p.title, `<article class="prose">${own.length ? meta : ""}${html}</article>`, ev));
  }

  // --- Walkthroughs --------------------------------------------------------------------------
  const tpl = WALKTHROUGH_BODY;
  const inline = (s: string | undefined) => esc(s ?? "").replace(/`([^`]+)`/g, "<code>$1</code>");
  for (const w of walkthroughs) {
    const s = w.spec;
    const snippet = (node: WtNode) => {
      const parts = (node.lines ?? []).map(([a, b]) => (lines(node.path) ?? []).slice(a - 1, b ?? a).map((l, i) => [a + i, l.replace(/\t/g, "  ")] as const));
      const flat = parts.flat().map(([, l]) => l);
      const indent = Math.min(...flat.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length), 99);
      const code: ([number, string] | null)[] = [];
      parts.forEach((p, i) => { if (i) code.push(null); for (const [n, l] of p) code.push([n, l.slice(indent === 99 ? 0 : indent)]); });
      const a = node.lines[0][0], b = node.lines.at(-1)![1] ?? a;
      return { ref: `${node.path}:${a}${b !== a ? `-${b}` : ""}`, code, gh: link.file(node.path, a, b) };
    };
    const bound = (n: WtNode) => (n.boundary ? { boundary: { kind: n.boundary.kind, note: inline(n.boundary.note) } } : {});
    const steps = s.steps.map((st) => ({ id: st.id, label: st.label, sub: st.sub ?? "", ...snippet(st), text: inline(st.text), out: st.out ?? "", ...bound(st), branches: (st.branches ?? []).map((b) => ({ id: b.id, label: b.label, sub: b.sub ?? "", ...snippet(b), text: inline(b.text), ...bound(b) })) }));
    const count = steps.length + steps.reduce((n, st) => n + st.branches.length, 0);
    const data = { steps, quiz: (s.quiz ?? []).map((q) => ({ q: inline(q.q), options: q.options.map(inline), answer: q.answer, why: inline(q.why), node: q.node })), default: s.default ?? steps[0].id };
    const audited = claims.filter((c) => c.page === `walkthrough/${w.id}` && c.audit);
    let body = tpl;
    for (const [k, v] of Object.entries({ TITLE: esc(s.title), SUB: inline(s.sub), BACKGROUND: (s.background ?? []).map(([t, d]) => `<li><span class="term">${inline(t)}</span> ${inline(d)}</li>`).join(""), INTUITION: (s.intuition ?? []).map((p) => `<p class="prose">${inline(p)}</p>`).join(""), OMITS: inline(s.omits), SHA: short, REPO: esc(atlas.config.name), COUNT: String(count), AUDIT: audited.length ? ` A verifier audited ${audited.length}: ${audited.filter((c) => c.audit!.verdict === "confirmed").length} confirmed.` : "" })) body = body.split(`%%${k}%%`).join(v);
    const rel = `walkthroughs/${w.id}.html`;
    write(rel, shell(rel, rel, s.label ?? s.title, `<link rel="stylesheet" href="../assets/walkthrough.css"><div class="wt">${body}</div><script type="application/json" id="wt-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script><script src="../assets/walkthrough.js" defer></script>`));
  }

  // --- Views ---------------------------------------------------------------------------------
  for (const { rel: name, text: html } of views) {
    const full = /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="../assets/kit.css"><style>body{padding:2px 2px 8px;background:transparent}</style></head><body>${html}<script src="../assets/kit.js"></script></body></html>`;
    write(`views/${path.posix.basename(name)}`, full);
  }

  // --- Architecture --------------------------------------------------------------------------
  if (modelViews.length || viewerOk) {
    const modelClaims = claims.filter((c) => c.kind === "model");
    const src = modelClaims.reduce((a: Record<string, number>, c) => ((a[c.source!] = (a[c.source!] ?? 0) + 1), a), {});
    const inferred = modelClaims.filter((c) => c.source === "inferred");
    const body = `<article class="prose"><h1>Architecture model</h1><p>One LikeC4 model, many views. Every element and relationship carries its evidence; open an element's details in the viewer to see it. Components and their dependencies are generated${atlas.config.model?.componentsFrom === "units" ? " from the services, layers and entry points the code declares, grouped by folder" : " from the import graph"}; people, systems, containers and deployment are hand-owned and cite config or docs.</p>
<div class="stats"><div class="stat"><div class="v">${modelClaims.length}</div><div class="l">model items with evidence</div></div>${Object.entries(src).map(([k, v]) => `<div class="stat"><div class="v">${v}</div><div class="l">from ${esc(k)}</div></div>`).join("")}</div>
${modelViews.filter((v) => v.id !== "index").map((v) => `<h2>${esc(v.title)}</h2>${v.description ? `<p>${esc(v.description)}</p>` : ""}${modelFigure(v.id, v.title, "")}`).join("")}
${hasReflexion ? `<p><a href="reflexion.html">Declared vs actual</a> compares the hand-owned relations with the dependencies in the code.</p>` : ""}
${viewerOk ? "" : `<p class="marker">The interactive viewer did not build; see the build log.</p>`}
${inferred.length ? `<h2>Inferred items (no direct evidence)</h2><ul>${inferred.map((c) => `<li><code>${esc(c.id.replace(/^model\//, ""))}</code>: ${esc(c.evidenceText)}</li>`).join("")}</ul>` : ""}</article>`;
    write("architecture.html", shell("architecture.html", "architecture.html", "Architecture model", body));
  }

  // --- Facts ---------------------------------------------------------------------------------
  {
    const sum = summary ? marked.parse(summary.replace(/^# .*\n/, "")) as string : "";
    const body = `<article class="prose"><h1>Structure and history</h1><p>Computed by <code>atlas analyze</code> from the import graph and git history; no model wrote any of it.${hasReflexion ? ` <a href="reflexion.html">Declared vs actual</a> checks the architecture model against these dependencies.` : ""}</p>
<h2>Change hotspots</h2>${chart("hotspots", facts)}<h2>Files that change together</h2>${chart("coupling", facts)}<h2>Import clusters vs modules</h2>${chart("clusters", facts)}<h2>Module sizes</h2>${chart("modules", facts)}<h2>Ask the graph</h2>${explore.factsLinks}<h2>Summary</h2>${sum}</article>`;
    write("facts.html", shell("facts.html", "facts.html", "Structure and history", body));
  }

  if (rules) {
    const { body, ev } = invariantsPage(rules, { render: (md: string) => renderMarkdown(md, "invariants.html", "invariants"), cite: citeHtml });
    write("invariants.html", shell("invariants.html", "invariants.html", "Invariants", body, ev));
  }

  if (reflexion) { const { body, ev } = reflexionPage(reflexion, evidencePayload); write("reflexion.html", shell("reflexion.html", "reflexion.html", "Reflexion", body, ev)); }

  // --- Code changes (atlas diff) ------------------------------------------------------------------
  for (const c of changes) {
    const { body, ev } = c.page;
    const rel = `changes/${c.id}.html`;
    write(rel, shell(rel, rel, c.subject, `<style>${CHANGE_CSS}</style>${body}`, ev));
  }

  // --- Agent files ---------------------------------------------------------------------------
  if (agentFiles.length) {
    const body = `<article class="prose"><h1>Agent context files</h1><p>Drafted files for coding agents, compared with what the repository has today. They live in <code>content/agent-files/</code> at the paths they would have in the repo; nothing here is applied to the repository.</p>${bySlug.has("agents") ? `<p>Read the rationale on [[agents]].</p>`.replace("[[agents]]", `<a href="agents.html">${esc(bySlug.get("agents")!.title)}</a>`) : ""}
${agentFiles.map((f) => `<h2><code>${esc(f)}</code></h2>${agentDiff(f)}`).join("")}</article>`;
    write("agent-files.html", shell("agent-files.html", "agent-files.html", "Agent context files", body));
  }

  // --- Evals ---------------------------------------------------------------------------------
  if (Object.keys(evals).length) write("evals.html", shell("evals.html", "evals.html", "Evaluations", `<article class="prose"><h1>Evaluations</h1>${Object.entries(evals).map(([k, e]) => `<h2>${esc(e.title ?? k)}</h2>${evalTable(e, k)}`).join("")}</article>`));

  // --- Claims --------------------------------------------------------------------------------
  {
    const ev: CitedMap = {};
    const rows = claims.map((c) => {
      const cites = (c.evidence ?? []).filter((e): e is Extract<Evidence, { start: number }> => !!e.path).map((e) => { const k = evidencePayload(ev, e.path, e.start, e.end, ""); ev[k].sha = e.sha256 ?? ""; return `<a class="cite" tabindex="0" href="${esc(ev[k].gh)}" data-k="${esc(k)}">${esc(path.posix.basename(e.path))}#L${e.start}${e.end !== e.start ? `-L${e.end}` : ""}</a>`; }).join(" ") || esc(c.evidenceText ?? "");
      const stale = refresh?.stale.some((s: Claim) => s.id === c.id);
      const pageHref = c.kind === "page" ? `${c.page}.html` : c.kind === "walkthrough" ? `walkthroughs/${c.page.split("/")[1]}.html` : "architecture.html";
      return `<tr><td><a href="${pageHref}">${esc(c.id)}</a></td><td>${esc(c.claim.slice(0, 300))}${c.audit?.note ? `<div class="ui-caption">${esc(c.audit.note)}</div>` : ""}</td><td>${cites}</td><td>${badge(c)}${stale ? ' <span class="marker">stale</span>' : ""}</td></tr>`;
    }).join("");
    const body = `<article class="prose" style="max-width:none"><h1>All claims and verdicts</h1>
<div class="stats"><div class="stat"><div class="v">${claims.length}</div><div class="l">grounded claims</div></div>${["confirmed", "partial", "wrong", "unsupported"].map((v) => `<div class="stat"><div class="v">${verdicts[v] ?? 0}</div><div class="l">audited ${v}</div></div>`).join("")}${refresh ? `<div class="stat"><div class="v">${refresh.stale.length}</div><div class="l">stale at ${refresh.to.slice(0, 8)}</div></div>` : ""}</div>
<div class="filter" data-mount="filter" data-table="claims-table" data-placeholder="Filter claims"></div>
<table class="claims-table" id="claims-table"><thead><tr><th>Claim</th><th>Text</th><th>Evidence</th><th>Verdict</th></tr></thead><tbody>${rows}</tbody></table></article>`;
    write("claims.html", shell("claims.html", "claims.html", "All claims", body, ev));
  }

  // --- Home ----------------------------------------------------------------------------------
  {
    const home = bySlug.get("index") ?? bySlug.get("overview");
    let intro = "", ev: CitedMap = {};
    if (home) ({ html: intro, ev } = renderMarkdown(home.body, "index.html", home.slug));
    const card = (href: string, t: string, s: string) => `<a class="card" href="${href}"><span class="t">${esc(t)}</span><span class="s">${esc(s)}</span></a>`;
    const audited = Object.values(verdicts).reduce((a, b) => a + b, 0);
    const sections = [
      ...pages.filter((p) => p !== home && p.meta.featured).map((p) => card(`${p.slug}.html`, p.meta.navTitle ?? p.title, p.meta.summary ?? p.group)),
      ...walkthroughs.map((w) => card(`walkthroughs/${w.id}.html`, w.spec.label ?? w.id, w.spec.title)),
      ...(modelViews.length ? [card("architecture.html", "Architecture model", `${modelViews.length} views, every item with evidence`)] : []),
      card("facts.html", "Structure and history", "Hotspots, co-change coupling, clusters vs folders"),
      ...(rules ? [card("invariants.html", "Invariants", `${rules.summary.rules} architecture rules: ${rules.summary.holds + rules.summary.excepted} hold, ${rules.summary.violated} violated`)] : []),
      ...(hasReflexion ? [card("reflexion.html", "Declared vs actual", "The architecture model checked against the dependencies in the code")] : []),
      ...explore.cards(card),
      ...(pages.some((p) => p.kind === "wiki") ? [card(`${pages.find((p) => p.kind === "wiki")!.slug}.html`, "Wiki", `${pages.filter((p) => p.kind === "wiki").length} pages, one per subsystem`)] : []),
      ...(agentFiles.length ? [card("agent-files.html", "Agent context files", `${agentFiles.length} drafted files, diffed against the repo`)] : []),
      card("claims.html", "Claims and verdicts", `${claims.length} claims${audited ? `, ${audited} audited` : ""}`),
    ];
    const shape = modelViews.find((v) => v.id === "containers");
    const flows = modelViews.filter((v) => v.dynamic).slice(0, 2);
    const pictures = [
      shape ? `<h2>The system</h2>${modelFigure(shape.id, shape.title, "")}` : "",
      flows.length ? `<h2>How work moves through it</h2>${flows.map((v) => modelFigure(v.id, v.title, "")).join("")}` : "",
      changes.length ? `<h2>Recent changes</h2><div class="cards">${changes.slice(-6).reverse().map((c) => card(`changes/${c.id}.html`, c.subject, `${c.files.length} files, ${c.edgesAdded.length} new and ${c.edgesRemoved.length} removed dependencies`)).join("")}</div>` : "",
    ].join("");
    const trust = `<p class="ui-caption">${claims.length} claims checked against commit <code>${short}</code>${audited ? `; ${audited} audited, ${verdicts.wrong ?? 0} wrong` : ""}${refresh ? `; ${refresh.stale.length} stale at ${refresh.to.slice(0, 8)}` : ""}.</p>`;
    const body = `<article class="prose" style="max-width:none">${home ? "" : `<h1>${esc(atlas.config.name)} atlas</h1>`}${intro ? `<div style="max-width:76ch">${intro}</div>` : ""}${pictures}<h2>Explore</h2><div class="cards">${sections.join("")}</div>${trust}</article>`;
    write("index.html", shell("index.html", "index.html", "Home", body, ev));
  }
  return { files, shell, counts: { pages: pages.length, walkthroughs: walkthroughs.length, views: views.length, viewer: viewerOk, claims: claims.length } };
}

interface Bar { label: string; value: number; ctx?: boolean }
function bars(items: Bar[], { mono = true, fmt = (v: number, _i?: Bar) => String(v) } = {}) {
  if (!items.length) return `<p class="ui-muted">No data.</p>`;
  const max = Math.max(...items.map((i) => i.value), 1);
  return `<div class="chart-bars">${items.map((i) => `<span class="lab" title="${esc(i.label)}" style="${mono ? "" : "font-family:var(--font-sans);font-size:12px"}">${esc(i.label)}</span><span class="bar${i.ctx ? " ctx" : ""}" style="width:${(100 * i.value) / max}%"></span><span class="val">${esc(fmt(i.value, i))}</span>`).join("")}</div>`;
}

function chart(kind: string, f: ChartFacts, caption?: string) {
  const cap = (t: string) => `<p class="ui-caption">${esc(caption || t)}</p>`;
  if (kind === "hotspots") return bars(f.hot.slice(0, 15).map((h) => ({ label: h.entity, value: h.revisions, ctx: h.with_test > h.revisions / 2 })), { fmt: (v) => `${v} revisions` }) + cap(`Revisions per file over ${f.gs?.months ?? "?"} months (${f.gs?.commits ?? "?"} commits). Gray: more than half of those changes came with the file's tests.`);
  if (kind === "coupling") return bars(f.coup.slice(0, 15).map((c) => ({ label: `${c.entity.split("/").slice(-2).join("/")} ↔ ${c.coupled.split("/").slice(-2).join("/")}`, value: c.degree, ctx: c.imports })), { fmt: (v) => `${v}%` }) + cap(`Share of commits that change both files. Blue: no import between them (hidden coupling); gray: they import each other.`);
  if (kind === "clusters") {
    const c = f.clusters;
    if (!c?.imports || c.imports.skipped) return `<p class="ui-muted">No clusters (install uv to run the clustering step).</p>`;
    const split = c.imports.split_modules.slice(0, 12);
    return `<p>Leiden clusters on the import graph agree with the module layout at ARI <b>${c.imports.ari_vs_modules}</b> (1 = identical). With co-change added: ARI ${c.combined?.ari_vs_modules ?? "n/a"}.</p>` + bars(split.map((s: { module: string; clusters: number }) => ({ label: s.module, value: s.clusters })), { fmt: (v) => `${v} clusters` }) + cap("Modules whose files fall into more than one import cluster: the layout and the dependencies disagree here.");
  }
  if (kind === "modules") return bars(Object.entries(f.modules).filter(([, m]) => m.files).sort((a, b) => b[1].loc - a[1].loc).slice(0, 20).map(([k, m]) => ({ label: k, value: m.loc })), { fmt: (v) => `${v} lines` }) + cap("Non-test lines per module.");
  return `<p class="marker">unknown chart ${esc(kind)}</p>`;
}

function evalTable(e: EvalSpec | undefined, name: string) {
  if (!e) return `<p class="marker">missing eval ${esc(name)}</p>`;
  const cols = e.columns ?? Object.keys(e.rows?.[0] ?? {});
  return `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${(e.rows ?? []).map((r) => `<tr>${cols.map((c) => `<td>${esc(Array.isArray(r) ? r[cols.indexOf(c)] : r[c] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>${e.notes ? `<p class="ui-caption">${esc(e.notes)}</p>` : ""}`;
}

const WALKTHROUGH_BODY = `<div class="ui-header">
	<p class="ui-title">%%TITLE%%</p>
	<p class="ui-sub">%%SUB%%</p>
</div>
<p class="h">What you need to know first</p>
<ul class="bg">%%BACKGROUND%%</ul>
<p class="h">The idea</p>
%%INTUITION%%
<p class="h">The path, step by step</p>
<div class="ui-row controls">
	<button class="ui-btn outline sm" id="prev" aria-label="Previous step"><i data-icon="chevron-left" class="sm"></i>Prev</button>
	<button class="ui-btn outline sm" id="next" aria-label="Next step">Next<i data-icon="chevron-right" class="sm"></i></button>
	<span class="ui-label ui-num" id="pos"></span>
</div>
<div id="flow" role="group" aria-label="%%TITLE%%">
	<svg id="wires" aria-hidden="true"></svg>
	<div id="rows"></div>
</div>
<p class="ui-caption cap">Solid boxes are the main path, in order. Dashed boxes are side branches. Select a box for its explanation and the real code. %%OMITS%%</p>
<p class="h">Check yourself</p>
<div id="quiz"></div>
<div class="ui-row" style="margin-top: 12px">
	<span class="ui-label ui-num" id="score"></span>
	<button class="ui-btn outline sm" id="reset">Reset quiz</button>
</div>
<p class="ui-caption" style="margin-top: 16px">Snippets are read from %%REPO%% at <code>%%SHA%%</code>, and each of the %%COUNT%% boxes is checked against its lines by <code>atlas check</code>.%%AUDIT%%</p>`;
