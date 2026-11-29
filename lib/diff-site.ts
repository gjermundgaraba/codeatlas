import path from "node:path";
import * as Effect from "effect/Effect";
import { CITE_RE, GRAPH_BUDGET, ROOT, esc, type CitedMap } from "./util.ts";
import { linker } from "./facts.ts";
import { loadLines, readJSON, readText, type Atlas } from "./io.ts";
import type { Change } from "./diff.ts";
import { siteScript } from "./site-script.ts";

type Rev = "base" | "head";
interface Story { intent?: string; callouts?: { text: string }[]; chapters?: { title: string; text?: string; files?: string[] }[] }

const MAX_HUNK_LINES = 240;

export const changePage = (atlas: Atlas, r: Change) =>
  Effect.gen(function* () {
    const story: Story | null = yield* readJSON(atlas.content("changes", `${r.id}.json`), null);
    const hunks = new Map(yield* Effect.forEach(r.files.filter((f) => !f.binary), (f) =>
      atlas.git("diff", "-M", "--no-color", "-U2", r.base, r.head, "--", ...(f.from ? [f.from, f.path] : [f.path])).pipe(Effect.orElseSucceed(() => ""), Effect.map((t) => [f.path, t] as const))));
    const { body, ev, cited } = renderChange(atlas, r, story, hunks);
    const at = { base: yield* loadLines(atlas.git, r.base, cited.filter((c) => c.rev === "base").map((c) => c.p)), head: yield* loadLines(atlas.git, r.head, cited.filter((c) => c.rev === "head").map((c) => c.p)) };
    for (const { k, rev, p } of cited) ev[k].lines = (at[rev](p) ?? []).slice(ev[k].start - 1, ev[k].end);
    return { body, ev };
  });

function renderChange(atlas: Atlas, r: Change, story: Story | null, hunks: Map<string, string>) {
  const ev: CitedMap = {};
  const cited: { k: string; rev: Rev; p: string }[] = [];
  const links = { base: linker(atlas.config.repoUrl, r.base), head: linker(atlas.config.repoUrl, r.head) };
  const evKey = (rev: Rev, p: string, a: number, b = a) => {
    const k = `${rev}:${p}#L${a}-L${b}`;
    if (!ev[k]) {
      cited.push({ k, rev, p });
      ev[k] = { path: `${p} (${rev === "base" ? r.base.slice(0, 7) : r.head.slice(0, 7)})`, start: a, end: b, lines: [], cut: 0, gh: links[rev].file(p, a, b), claims: [], sha: "" };
    }
    return k;
  };
  const cite = (rev: Rev, p: string, a: number, b = a) => `<a class="cite" tabindex="0" href="${esc(ev[evKey(rev, p, a, b)].gh)}" data-k="${esc(evKey(rev, p, a, b))}">${esc(path.posix.basename(p))}:${a}</a>`;
  // A component's own name, with its container when several touched components share the name (api.src, store.src).
  const names = [...r.components.map((c) => c.id), ...r.neighbors];
  const prose = (t: string | undefined) => esc(t ?? "").replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(CITE_RE, (_, p: string, a: string, b: string | undefined, c: string | undefined) => (c ? `<code>${c.slice(0, 8)}</code>` : cite("head", p.trim(), +a, +(b ?? a))));
  const short = (c: string) => { const last = c.split(".").slice(-1)[0]; return names.filter((x) => x.split(".").slice(-1)[0] === last).length > 1 ? c : last; };
  const n = (x: number, w: string) => `${x} ${w}${x === 1 ? "" : "s"}`;
  const plus = r.files.reduce((a, f) => a + f.added, 0), minus = r.files.reduce((a, f) => a + f.removed, 0);

  // --- Architecture delta -------------------------------------------------------------------------
  const touched = r.components.filter((c) => !c.id.startsWith("("));
  const moved = [...r.edgesAdded, ...r.edgesRemoved].flatMap((e) => [e.from, e.to]);
  const shown = [...new Set([...touched.map((c) => c.id), ...r.neighbors.filter((x) => moved.includes(x))])].slice(0, GRAPH_BUDGET.nodes);
  const inView = new Set(shown);
  const budget = GRAPH_BUDGET.edgesPerNode * shown.length;
  const edges: { from: string; to: string; label: string; highlight?: boolean; dashed?: boolean; k: string }[] = [];
  for (const e of r.edgesAdded) if (inView.has(e.from) && inView.has(e.to)) edges.push({ from: e.from, to: e.to, label: `new: ${e.count > 1 ? `${e.count} imports` : "imports"}`, highlight: true, k: evKey("head", e.file, e.line) });
  for (const e of r.edgesRemoved) if (inView.has(e.from) && inView.has(e.to)) edges.push({ from: e.from, to: e.to, label: "removed", dashed: true, k: evKey("base", e.file, e.line) });
  for (const e of [...(r.context ?? [])].sort((a, b) => b.count - a.count)) if (edges.length < budget && inView.has(e.from) && inView.has(e.to)) edges.push({ from: e.from, to: e.to, label: "imports", k: evKey("head", e.file, e.line) });
  const comp = new Map<string, (typeof r.components)[number]>(r.components.map((c) => [c.id, c]));
  const nodes = shown.map((id) => { const c = comp.get(id); return { id, label: short(id), sub: c ? `${c.change === "edited" ? "" : c.change + " · "}+${c.added} −${c.removed}, ${n(c.files, "file")}` : "unchanged", highlight: !!c }; });
  const title = r.edgesAdded.length || r.edgesRemoved.length
    ? `This change ${[r.edgesAdded.length && `adds ${n(r.edgesAdded.length, "dependency")}`, r.edgesRemoved.length && `removes ${r.edgesRemoved.length}`].filter(Boolean).join(" and ")} between components, across ${n(touched.length, "touched component")}`
    : `This change stays inside the existing dependencies of ${n(touched.length, "component")}`;
  const diagram = nodes.length && edges.length
    ? `<figure class="diagram"><p class="dg-title">${esc(title)}</p><script type="application/json">${JSON.stringify({ title, kind: "flow", nodes, edges: edges.slice(0, budget) }).replace(/</g, "\\u003c")}</script><figcaption class="ui-caption">Blue boxes changed; gray boxes are unchanged components on a dependency the change adds or removes. Blue arrows are dependencies the change adds, dashed arrows ones it removes. Select an arrow for the import behind it.</figcaption></figure>`
    : `<p class="dg-title">${esc(title)}</p><div class="chips">${touched.map((c) => `<span class="ui-chip">${esc(short(c.id))} +${c.added} −${c.removed}</span>`).join(" ")}</div>`;

  // --- Blast radius ---------------------------------------------------------------------------------
  const bc = Object.entries(r.blast.components).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const max = Math.max(1, ...bc.map(([, v]) => v));
  const blast = `<h2>Who it can break</h2><p>${n(r.blast.files, "other file")} in ${n(Object.keys(r.blast.components).length, "component")} reach the changed code${r.blast.entries.length ? `, from ${n(r.blast.entries.length, "entry point")}` : ""}.</p>
${bc.length ? `<div class="chart-bars">${bc.map(([c, v]) => `<span class="lab">${esc(c)}</span><span class="bar" style="width:${(100 * v) / max}%"></span><span class="val">${n(v, "file")}</span>`).join("")}</div>` : ""}
${r.blast.entries.length ? `<ul class="entries">${r.blast.entries.slice(0, 15).map((e) => `<li><span class="ui-chip">${esc(e.kind)}</span> ${esc(e.label)} ${cite("head", e.file, e.line)}</li>`).join("")}</ul>` : ""}`;

  // --- Risks ----------------------------------------------------------------------------------------
  const k = r.risks, risk: [string, string, boolean?][] = [];
  for (const c of story?.callouts ?? []) risk.push(["warning", prose(c.text), true]);
  for (const c of k.newCycles) risk.push(["danger", `New import cycle between ${c.map(short).join(", ")}`]);
  if (Array.isArray(k.rulesBroken)) for (const v of k.rulesBroken) risk.push(["danger", `Breaks rule <b>${esc(v.rule)}</b>: ${esc(v.what)} ${(v.evidence ?? []).map((e) => cite("head", e.file, e.line)).join(" ")}`, true]);
  const containerDiv = new Set((Array.isArray(k.divergences) ? k.divergences : []).filter((d) => d.level === "container").map((d) => `${d.from} -> ${d.to}`));
  const lift = (x: string) => x.split(".").slice(0, 2).join(".");
  if (Array.isArray(k.divergences)) for (const d of k.divergences) if (d.level === "container" || !containerDiv.has(`${lift(d.from)} -> ${lift(d.to)}`)) risk.push(["warning", `New dependency the architecture model does not declare: ${esc(d.from)} → ${esc(d.to)} ${d.evidence.map((e) => cite("head", e.file, e.line)).join(" ")}`, true]);
  for (const m of k.missingPartners.slice(0, 10)) risk.push(["warning", `<code>${esc(m.changed)}</code> changed without <code>${esc(m.partner)}</code>; they change together in ${m.degree}% of their commits${m.imports ? "" : " with no import between them"}`, true]);
  if (k.staleClaims?.length) risk.push(["info", `${n(k.staleClaims.length, "atlas claim")} cite lines this change edits: ${k.staleClaims.slice(0, 5).map((c) => `<span class="ui-chip">${esc(c.id)}</span>`).join(" ")}${k.staleClaims.length > 5 ? ` and ${k.staleClaims.length - 5} more` : ""}; \`atlas refresh\` sorts them`, true]);
  const risks = `<h2>Risks</h2>${risk.length ? `<ul class="risks">${risk.map(([tone, html, raw]) => `<li><span class="ui-status" data-tone="${tone}"></span><span>${raw ? html : esc(html)}</span></li>`).join("")}</ul>` : `<p class="ui-muted">No new cycles${k.rulesBroken ? ", no rules broken" : ""}${k.divergences ? ", no undeclared dependencies" : ""}, and no usual co-change partner left out.</p>`}`;

  // --- Review order ---------------------------------------------------------------------------------
  const declsBy = new Map<string, (typeof r.decls)[number][]>();
  for (const d of r.decls) { const f = d.at === "base" ? (r.files.find((x) => (x.from ?? x.path) === d.file)?.path ?? d.file) : d.file; if (!declsBy.has(f)) declsBy.set(f, []); declsBy.get(f)!.push(d); }
  const hunkHtml = (f: (typeof r.files)[number]) => {
    const L = (hunks.get(f.path) ?? "").split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ |similarity|rename )/.test(l));
    const cut = Math.max(0, L.length - MAX_HUNK_LINES);
    return `<pre class="hunk">${L.slice(0, MAX_HUNK_LINES).map((l) => `<span class="${l[0] === "+" ? "add" : l[0] === "-" ? "del" : l.startsWith("@@") ? "at" : ""}">${esc(l) || " "}</span>`).join("\n")}${cut ? `\n<span class="at">… ${cut} more lines</span>` : ""}</pre>`;
  };
  const groups: { title: string; text?: string; files: string[] }[] = story?.chapters?.length ? story.chapters.map((c) => ({ title: c.title, text: c.text, files: [...new Set(c.files ?? [])].filter((p) => r.files.some((x) => x.path === p)) })) : r.review.map((g) => ({ title: g.component, files: g.files }));
  if (story?.chapters?.length) { const listed = new Set(groups.flatMap((g) => g.files)); const rest = r.files.map((f) => f.path).filter((p) => !listed.has(p)); if (rest.length) groups.push({ title: "Everything else", files: rest }); }
  const review = `<h2>Review in this order</h2><p class="ui-muted">${story?.chapters?.length ? "Chapters in the order the change builds up." : "Components the others depend on come first."}</p>${groups.map((g, i) => `<h3>${i + 1}. ${esc(g.title)}</h3>${g.text ? `<p>${prose(g.text)}</p>` : ""}${g.files.map((p) => {
    const f = r.files.find((x) => x.path === p)!;
    const ds = (declsBy.get(p) ?? []).map((d) => `<span class="ui-chip" data-change="${d.change}">${d.change === "added" ? "+" : d.change === "removed" ? "−" : "~"} ${esc(d.name)}</span>`).join(" ");
    return `<details class="file"><summary><code>${esc(f.from ? `${f.from} → ${p}` : p)}</code> <span class="ui-num ui-muted">+${f.added} −${f.removed}</span> ${ds}</summary>${f.binary ? "<p class=\"ui-muted\">binary</p>" : hunkHtml(f)}</details>`;
  }).join("")}`).join("")}`;

  const body = `<article class="prose change" style="max-width:none"><h1>${esc(r.subject)}</h1>${story?.intent ? `<p class="intent">${prose(story.intent)}</p>` : ""}
<p class="pagemeta"><span><code>${r.base.slice(0, 8)}..${r.head.slice(0, 8)}</code></span><span>${n(r.commits, "commit")}</span><span>${n(r.files.length, "file")} <span class="ui-num">+${plus} −${minus}</span></span><span>${n(r.decls.length, "declaration")} changed</span></p>
${diagram}${risks}${blast}${review}
<p class="ui-caption">${story ? "The intent, chapters and callouts were written by an agent (<code>atlas check</code> verifies their citations at the head commit); everything else was computed" : "Computed"} by <code>atlas diff</code> from the code at both commits${story ? "" : "; no model wrote any of it"}.</p></article>`;
  return { body, ev, cited };
}

export const CHANGE_CSS = `.change .intent { font-size: 15px; max-width: 76ch; } .change .risks { list-style: none; padding: 0; } .change .risks .ui-chip { white-space: nowrap; } .change .risks li { display: flex; gap: 8px; align-items: baseline; margin: 6px 0; }
.change .entries { list-style: none; padding: 0; } .change .entries li { margin: 4px 0; }
.change details.file { border-top: 1px solid var(--border); padding: 6px 0; } .change details.file summary { cursor: pointer; }
.change .ui-chip[data-change="added"] { color: var(--success); } .change .ui-chip[data-change="removed"] { color: var(--destructive); }
.change pre.hunk { font: 11px/16px var(--font-mono); overflow-x: auto; padding: 8px; background: var(--card); border-radius: 6px; }
.change pre.hunk .add { color: var(--success); } .change pre.hunk .del { color: var(--destructive); } .change pre.hunk .at { color: var(--muted-foreground); }`;

/** One self-contained HTML file: the site's styles and scripts inlined, so it opens anywhere. */
export const standalonePage = (atlas: Atlas, r: Change) =>
  Effect.gen(function* () {
  const { body, ev } = yield* changePage(atlas, r);
  const inline = (text: string) => text.replace(/<\/script/gi, "<\\/script");
  const assets = Object.fromEntries(yield* Effect.forEach(["kit.css", "site.css", "kit.js"], (f) => Effect.map(readText(path.join(ROOT, "site/assets", f)), (t) => [f, inline(t)] as const)));
  const asset = (f: string) => assets[f];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.subject)} · ${esc(atlas.config.name)}</title>
<style>${asset("kit.css")}\n${asset("site.css")}\n${CHANGE_CSS}\nmain.solo { max-width: 1000px; margin: 0 auto; padding: 24px 20px 48px; }</style></head>
<body><main class="solo">${body}</main>
<script type="application/json" id="ev">${JSON.stringify(ev).replace(/</g, "\\u003c")}</script><script>${asset("kit.js")}</script><script>${inline(siteScript())}</script></body></html>`;
  });
