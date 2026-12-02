import path from "node:path";
import * as Effect from "effect/Effect";
import { CITE_RE, ROOT, esc, plural, type CitedMap } from "./util.ts";
import { linker, type Change, type Changed, type Shown } from "./facts.ts";
import { drawFigure, layoutGraph, themedBox, themedLine, type Arrow, type Box, type Paint } from "./figure.ts";
import { loadLines, readText, type Atlas } from "./io.ts";
import { loadChangeNarration, type ChangeNarration } from "./content.ts";
import { lineTotals } from "./diff.ts";
import { siteScript } from "./site-script.ts";
import { chip, code, commitChip, figure, island, withCode } from "./html.ts";
import { EDGES } from "./edges.ts";

type Rev = "base" | "head";

const CHANGE_WORD: Record<Changed, string> = { added: "new", removed: "removed", edited: "edited" };
const changePaint = (change: Shown): Paint => ({ ...themedBox(change !== "unchanged"), ...(change === "added" && { stroke: "var(--success)" }), ...(change === "removed" && { stroke: "var(--destructive)", opacity: 0.6 }) });

const MAX_HUNK_LINES = 240;
const PARTNERS_SHOWN = 10;

export const changePage = (atlas: Atlas, r: Change) =>
  Effect.gen(function* () {
    const { value: story } = yield* loadChangeNarration(atlas, r.id);
    const hunks = new Map(yield* Effect.forEach(r.files.filter((f) => !f.binary), (f) =>
      atlas.git("diff", "-M", "--no-color", "-U2", r.base, r.head, "--", ...(f.from ? [f.from, f.path] : [f.path])).pipe(Effect.orElseSucceed(() => ""), Effect.map((t) => [f.path, t] as const))));
    const { body, ev, cited } = yield* renderChange(atlas, r, story, hunks);
    const at = { base: yield* loadLines(atlas.at(r.base), cited.filter((c) => c.rev === "base").map((c) => c.p)), head: yield* loadLines(atlas.at(r.head), cited.filter((c) => c.rev === "head").map((c) => c.p)) };
    for (const { k, rev, p } of cited) ev[k].lines = (at[rev](p) ?? []).slice(ev[k].start - 1, ev[k].end);
    return { body, ev };
  });

const renderChange = (atlas: Atlas, r: Change, story: ChangeNarration | undefined, hunks: Map<string, string>) => Effect.gen(function* () {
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
  const cite = (rev: Rev, p: string, a: number, b = a) => { const k = evKey(rev, p, a, b); return chip(k, ev[k].gh, p, a, b); };
  const names = [...new Set([...r.components.map((c) => c.id), ...r.diagram.nodes.filter((n) => n.kind === "component").map((n) => n.id)])];
  const prose = (t: string | undefined) => withCode(t ?? "")
    .replace(CITE_RE, (_, p: string, a: string, b: string | undefined, c: string | undefined) => (c ? commitChip(links.head.commit(c), c) : cite("head", p.trim(), +a, +(b ?? a))));
  const short = (c: string) => { const last = c.split(".").slice(-1)[0]; return names.filter((x) => x.split(".").slice(-1)[0] === last).length > 1 ? c : last; };
  const { plus, minus } = lineTotals(r);

  const kids = new Map<string, Box<string>[]>();
  const items = r.diagram.nodes.flatMap((n) => (n.kind === "component" ? [] : [n]));
  for (const n of items) {
    const rev: Rev = n.change === "removed" ? "base" : "head";
    const where = n.kind === "file" ? (n.names.length ? `${n.names.slice(0, 2).join(", ")}${n.names.length > 2 ? ` +${n.names.length - 2}` : ""}` : n.file.split("/").at(-2) ?? "") : n.file.split("/").pop();
    const sub = `${n.change === "unchanged" ? "uses it" : `${CHANGE_WORD[n.change]}${n.kind === "file" ? " file" : ""}`} · ${where}`;
    (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push({ id: n.id, title: n.name === "(top-level)" ? "top-level code" : n.name, sub, paint: changePaint(n.change), ref: evKey(rev, n.file, n.start, n.end) });
  }
  const k = r.risks, key = (e: { from: string; to: string }) => `${e.from}>${e.to}`;
  const drawnNode = new Map(r.diagram.nodes.map((n) => [n.id, n]));
  const added = new Set(r.diagram.edges.filter((e) => e.change === "added").map(key));
  const undeclared = new Set((k.divergences ?? []).map(key).filter((x) => added.has(x)));
  const broken = new Map<string, string>();
  for (const c of k.newCycles) for (const e of c.edges) if (added.has(key(e))) broken.set(key(e), "closes a cycle");
  for (const v of k.rulesBroken ?? []) for (const e of v.edges) if (added.has(key(e))) broken.set(key(e), `breaks ${v.rule}`);
  const arrows = r.diagram.edges.map((e): Arrow<string> => {
    const why = broken.get(key(e)) ?? (undeclared.has(key(e)) ? "new, undeclared" : undefined);
    return {
      from: e.from, to: e.to, label: why ?? (e.change === "added" ? "new" : e.change === "removed" ? "removed" : "uses"),
      line: e.change === "removed" ? "dashed" : "solid", color: broken.has(key(e)) ? "var(--destructive)" : undeclared.has(key(e)) ? "var(--warning)" : themedLine(e.change === "added"),
      ref: evKey(e.change === "removed" ? "base" : "head", e.file, e.line), mark: why && "risk",
    };
  });
  const ghosts = new Set<string>();
  for (const m of k.missingPartners.slice(0, PARTNERS_SHOWN)) {
    const at = m.node && drawnNode.get(m.node);
    if (!at) continue;
    if (!ghosts.has(m.partner)) {
      ghosts.add(m.partner);
      const home = m.partnerNode && drawnNode.get(m.partnerNode)?.kind === "component" ? m.partnerNode : "";
      (kids.get(home) ?? kids.set(home, []).get(home)!).push({ id: m.partner, title: m.partner.split("/").pop()!, sub: "unchanged · usually changes with it", paint: { ...themedBox(), stroke: "var(--warning)" }, line: "dotted", ref: evKey("head", m.partner, 1), mark: "risk" });
    }
    arrows.push({ from: at.id, to: m.partner, label: `${m.degree}% together`, line: "dotted", color: "var(--warning)", head: false, mark: "risk" });
  }
  const comp = new Map(r.components.map((c) => [c.id, c]));
  const boxes = [...r.diagram.nodes.flatMap((n): Box<string>[] => {
    if (n.kind !== "component") return [];
    const c = comp.get(n.id), children = kids.get(n.id);
    const title = `${short(n.id)}${children && n.hidden ? ` · ${n.hidden} more changed` : ""}`;
    return [{ id: n.id, title, sub: c ? `${c.change === "edited" ? "" : c.change + " · "}+${c.added} −${c.removed}, ${plural(c.files, "file")}` : n.change === "unchanged" ? "unchanged" : undefined, paint: themedBox(n.change !== "unchanged"), children }];
  }), ...(kids.get("") ?? [])];
  const title = r.headline;
  const diagram = boxes.length
    ? `<div id="change-diagram">${figure(drawFigure(`change-${r.id}`, title, yield* layoutGraph({ boxes, arrows }), (k) => k), `Dashed boxes are components, with the declarations and files the change adds (green), edits (blue) and removes (red) inside, and unchanged code that uses what it edits (gray). Blue arrows are references the change adds, dashed arrows ones it removes.${undeclared.size ? " Amber arrows are new dependencies the architecture model does not declare." : ""}${broken.size ? " Red arrows break an architecture rule or close an import cycle." : ""}${ghosts.size ? " Dotted amber boxes are files that usually change together with the one they are joined to, which this change leaves alone." : ""} Select a box or an arrow for its code.`, title)}</div>`
    : `<p class="dg-heading">${withCode(title)}</p>`;

  const tree = r.blast.tree, drawnRoots = tree.nodes.filter((n) => n.role === "root").length;
  const treeBoxes = tree.nodes.map((n): Box<string> => {
    const base = { id: n.id, ref: evKey("head", n.file, n.line) };
    if (n.role === "changed") return { ...base, title: n.name === "(top-level)" ? "top-level code" : n.name, sub: `${CHANGE_WORD[n.change]} · ${n.file.split("/").pop()}`, paint: changePaint(n.change) };
    if (n.role === "root") return { ...base, title: n.label, sub: n.kind === "Entry" ? "entry point" : `nothing uses it · ${n.file.split("/").pop()}`, paint: { ...themedBox(), stroke: "var(--foreground)" } };
    return { ...base, title: n.file.split("/").pop()!, sub: `${n.names.slice(0, 2).join(", ")}${n.names.length > 2 ? ` +${n.names.length - 2}` : ""}`, paint: themedBox() };
  });
  const treeArrows = tree.edges.map((e): Arrow<string> => ({ from: e.from, to: e.to, label: EDGES[e.kind], line: "solid", color: themedLine(), ref: evKey("head", e.file, e.line) }));
  const treeTitle = `How the changed code is reached from ${plural(drawnRoots, "root")}`;
  const roots = r.blast.roots.length;
  const blast = `<h2>Who it can break</h2><p>${plural(r.blast.files, "other file")} use the changed code${roots ? `, reached from ${plural(roots, "root")}: entry points and code nothing else uses${drawnRoots < roots ? `; the ${drawnRoots} nearest are drawn` : ""}` : ", and nothing outside the change reaches it"}.</p>
${treeBoxes.length ? figure(drawFigure(`blast-${r.id}`, treeTitle, yield* layoutGraph({ boxes: treeBoxes, arrows: treeArrows, direction: "UP" }), (k) => k), "Each root (black outline, at the bottom) reaches the changed code (green when added, blue when edited) along its shortest path, which ends where it first enters the change. Unchanged code on a path is one box per file, named by the declarations the path passes through. Arrows point from a user to what it uses. Select a box or an arrow for its code.", treeTitle) : ""}`;

  const risk: [string, string, boolean?][] = [];
  for (const c of story?.callouts ?? []) risk.push(["warning", prose(c.text), true]);
  for (const c of k.newCycles) if (!c.edges.some((e) => broken.has(key(e)))) risk.push(["danger", `New import cycle between ${c.components.map(short).join(", ")}`]);
  for (const v of k.rulesBroken ?? []) if (!v.edges.some((e) => broken.has(key(e)))) risk.push(["danger", `Breaks rule <b>${esc(v.rule)}</b>: ${esc(v.what)} ${v.evidence.map((e) => cite("head", e.file, e.line)).join(" ")}`, true]);
  for (const d of k.divergences ?? []) if (!undeclared.has(key(d))) risk.push(["warning", `New dependency the architecture model does not declare: ${esc(short(d.from))} → ${esc(short(d.to))} ${d.evidence.map((e) => cite("head", e.file, e.line)).join(" ")}`, true]);
  for (const m of k.missingPartners.slice(0, PARTNERS_SHOWN)) if (!ghosts.has(m.partner)) risk.push(["warning", `${code(m.changed)} changed without ${code(m.partner)}; they change together in ${m.degree}% of their commits${m.imports ? "" : " with no import between them"}`, true]);
  if (k.staleClaims?.length) risk.push(["info", `${plural(k.staleClaims.length, "atlas claim")} cite lines this change edits: ${k.staleClaims.slice(0, 5).map((c) => `<span class="ui-chip">${esc(c.id)}</span>`).join(" ")}${k.staleClaims.length > 5 ? ` and ${k.staleClaims.length - 5} more` : ""}; <code>atlas refresh</code> sorts them`, true]);
  const marked = undeclared.size + broken.size + ghosts.size;
  const risks = `<h2>Risks</h2>${risk.length ? `<ul class="risks">${risk.map(([tone, html, raw]) => `<li><span class="ui-status" data-tone="${tone}"></span><span>${raw ? html : esc(html)}</span></li>`).join("")}</ul>` : marked ? `<p class="ui-muted">Every risk is marked on the diagram.</p>` : `<p class="ui-muted">No new cycles${k.rulesBroken ? ", no rules broken" : ""}${k.divergences ? ", no undeclared dependencies" : ""}, and no usual co-change partner left out.</p>`}`;

  const declsBy = new Map<string, (typeof r.decls)[number][]>();
  for (const d of r.decls) { const f = d.headFile ?? d.file; if (!declsBy.has(f)) declsBy.set(f, []); declsBy.get(f)!.push(d); }
  const hunkHtml = (f: (typeof r.files)[number]) => {
    const L = (hunks.get(f.path) ?? "").split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ |similarity|rename )/.test(l));
    const cut = Math.max(0, L.length - MAX_HUNK_LINES);
    return `<pre class="hunk">${L.slice(0, MAX_HUNK_LINES).map((l) => `<span class="${l[0] === "+" ? "add" : l[0] === "-" ? "del" : l.startsWith("@@") ? "at" : ""}">${esc(l) || " "}</span>`).join("\n")}${cut ? `\n<span class="at">… ${cut} more lines</span>` : ""}</pre>`;
  };
  const narrated = !!story?.chapters.length;
  const groups: { title: string; text?: string; files: readonly string[]; nodes: readonly string[] }[] = narrated
    ? story!.chapters.map((c) => ({ title: c.title, text: c.text, files: [...new Set(c.files)].filter((p) => r.files.some((x) => x.path === p)), nodes: c.nodes }))
    : r.review.map((g) => ({ title: g.component, files: g.files, nodes: [] }));
  if (narrated) { const listed = new Set(groups.flatMap((g) => g.files)); const rest = r.files.map((f) => f.path).filter((p) => !listed.has(p)); if (rest.length) groups.push({ title: "Everything else", files: rest, nodes: [] }); }
  const lit = (nodes: readonly string[]) => r.diagram.nodes.filter((n) => nodes.includes(n.id) || (n.kind !== "component" && nodes.includes(n.parent))).map((n) => n.id);
  const fileButton = (p: string, id: string) => {
    const f = r.files.find((x) => x.path === p)!, name = code(f.from ? `${f.from} → ${p}` : p);
    const ds = (declsBy.get(p) ?? []).map((d) => `<span class="ui-chip" data-change="${d.change}">${d.change === "added" ? "+" : d.change === "removed" ? "−" : "~"} ${esc(d.name)}</span>`).join(" ");
    return `<li><button type="button" class="file" popovertarget="${id}">${name} <span class="ui-num ui-muted">+${f.added} −${f.removed}</span></button> ${ds}<div popover id="${id}" class="hunks"><p>${name}</p>${f.binary ? "<p class=\"ui-muted\">binary</p>" : hunkHtml(f)}</div></li>`;
  };
  const review = `<h2>Review in this order</h2><p class="ui-muted">${narrated ? "Chapters in the order the change builds up. Each one lights its part of the diagram." : "Components the others depend on come first."} Select a file for its diff.</p><div class="chapters">${narrated ? `<div data-mount="chapters" data-for="change-diagram" data-count="${groups.length}"></div>` : ""}${groups.map((g, i) => `<section class="chapter" data-lit="${esc(JSON.stringify(lit(g.nodes)))}"><h3>${i + 1}. ${esc(g.title)}</h3>${g.text ? `<p>${prose(g.text)}</p>` : ""}<ul class="files">${g.files.map((p, j) => fileButton(p, `hunks-${i}-${j}`)).join("")}</ul></section>`).join("")}</div>`;

  const body = `<article class="prose change" style="max-width:none"><h1>${esc(r.title)}</h1>${story?.intent ? `<p class="intent">${prose(story.intent)}</p>` : ""}
<p class="pagemeta"><span><code>${r.base.slice(0, 8)}..${r.head.slice(0, 8)}</code></span><span>${plural(r.commits, "commit")}</span><span>${plural(r.files.length, "file")} <span class="ui-num">+${plus} −${minus}</span></span><span>${plural(r.decls.length, "declaration")} changed</span></p>
${diagram}${review}${risks}${blast}
<p class="ui-caption">${story ? "The intent, chapters and callouts were written by an agent (<code>atlas check</code> verifies their citations at the head commit); everything else was computed" : "Computed"} by <code>atlas diff</code> from the code at both commits${story ? "" : "; no model wrote any of it"}.</p></article>`;
  return { body, ev, cited };
});

export const standalonePage = (atlas: Atlas, r: Change) =>
  Effect.gen(function* () {
  const { body, ev } = yield* changePage(atlas, r);
  const inline = (text: string) => text.replace(/<\/script/gi, "<\\/script");
  const assets = Object.fromEntries(yield* Effect.forEach(["kit.css", "site.css", "change.css"], (f) => Effect.map(readText(path.join(ROOT, "site/assets", f)), (t) => [f, inline(t)] as const)));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.title)} · ${esc(atlas.config.name)}</title>
<style>${assets["kit.css"]}\n${assets["site.css"]}\n${assets["change.css"]}\nmain.solo { max-width: 1000px; margin: 0 auto; padding: 24px 20px 48px; }</style></head>
<body><main class="solo">${body}</main>
${island(ev, "ev")}<script>${inline(siteScript())}</script></body></html>`;
  });
