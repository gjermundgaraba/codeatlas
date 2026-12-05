import path from "node:path";
import * as Effect from "effect/Effect";
import { citedRange, citationGroups, markdownLines } from "../claims/citations.ts";
import { ROOT } from "../core/config.ts";
import { esc } from "../core/text.ts";
import { type CitedMap, linker, plainText } from "../core/labels.ts";
import { VERDICTS, auditTally, describeAudits, type Audit, type Claim } from "../claims/claims.ts";
import { copyFile, exists, makeDirectory, readDirectory, remove, loadLines, writeText, type Atlas } from "../core/io.ts";
import { loadFacts } from "../facts/load.ts";
import { NAV_GROUPS, embedPattern, loadPages, proseEmbeds } from "../claims/pages.ts";
import { loadRefresh } from "../claims/refresh.ts";
import { siteScript } from "../core/bundle.ts";
import { drawFigure } from "../core/figure.ts";
import { chip, commitChip, island, marked, withCode, type CiteChip } from "../core/html.ts";
import { TECHNIQUES, embedKinds } from "../techniques/index.ts";
import type { SiteLoad, SitePart, SiteRender } from "../techniques/technique.ts";
import type { CheckResult } from "../check.ts";

const MAX_LINES = 160;
const EMBED_RE = embedPattern(embedKinds);

export const buildSite = (atlas: Atlas, checked: CheckResult) =>
  Effect.gen(function* () {
    const out = atlas.build("site");
    yield* remove(out);
    yield* makeDirectory(path.join(out, "assets"));
    for (const dir of [path.join(ROOT, "site/assets"), ...TECHNIQUES.map((t) => path.join(ROOT, "lib/techniques", t.name, "assets"))]) {
      if (!(yield* exists(dir))) continue;
      for (const f of yield* readDirectory(dir)) yield* copyFile(path.join(dir, f), path.join(out, "assets", f));
    }
    yield* writeText(path.join(out, "assets", "site.js"), siteScript());

    const facts = yield* loadFacts(atlas);
    const pages = yield* loadPages(atlas);
    const embeds = pages.flatMap((p) => proseEmbeds(EMBED_RE, p.body, p.slug, p.slug, p.bodyOffset, true));
    const load: SiteLoad = { atlas, out, facts, pages, embeds: (kind) => embeds.filter((e) => e.kind === kind) };
    const parts: SitePart[] = [];
    for (const t of TECHNIQUES) if (t.site) parts.push(yield* t.site(load, checked.results.get(t) ?? null));
    const cited = checked.claims.flatMap((c) => c.evidence.flatMap((e) => ("path" in e ? [e.path] : [])));
    const lines = yield* loadLines(atlas.at(facts.head), [...parts.flatMap((p) => [...(p.read ?? [])]), ...cited]);
    const refresh = yield* loadRefresh(atlas);
    const site = renderSite(atlas, { head: facts.head, pages, parts, claims: checked.claims, audits: checked.audits, refresh }, lines);
    yield* Effect.forEach(site.files, ([rel, html]) => writeText(path.join(out, rel), html), { concurrency: 16, discard: true });
    return `site: ${out} (${[`${pages.length} pages`, ...parts.flatMap((p) => (p.summary ? [p.summary] : [])), `${checked.claims.length} claims`].join(", ")})`;
  });

interface RenderInput { head: string; pages: Effect.Success<ReturnType<typeof loadPages>>; parts: SitePart[]; claims: readonly Claim[]; audits: Audit[]; refresh: Effect.Success<ReturnType<typeof loadRefresh>> }

function renderSite(atlas: Atlas, { head, pages, parts, claims, audits, refresh }: RenderInput, lines: (p: string) => string[] | null) {
  const short = head.slice(0, 8);
  const link = linker(atlas.config.repoUrl, head);
  const claimById = new Map(claims.map((c) => [c.id, c]));
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const auditOf = new Map(audits.map((a) => [a.claim, a]));
  const pageAudits = (page: string) => audits.filter((a) => a.page === page);
  const allAudits = auditTally(audits);
  const embedders = Object.assign({}, ...parts.map((p) => p.embeds ?? {})) as NonNullable<SitePart["embeds"]>;
  const hrefOf = Object.assign({ page: (c: Claim) => `${c.page}.html` }, ...parts.map((p) => p.claimHref ?? {})) as NonNullable<SitePart["claimHref"]>;

  const nav = [
    { group: "Start", href: "index.html", title: "Home", order: 0 },
    ...pages.filter((p) => p.slug !== "index").map((p) => ({ group: p.group, href: `${p.slug}.html`, title: p.meta.navTitle ?? p.title, order: p.order })),
    ...parts.flatMap((p) => p.nav ?? []),
    { group: "Evaluation", href: "claims.html", title: "All claims and verdicts", order: 90 },
  ];
  const linked = new Set(nav.map((n) => n.href));
  const rankOf = (g: string) => { const i = NAV_GROUPS.indexOf(g.split(":")[0].trim()); return (i < 0 ? NAV_GROUPS.length : i) + (g.includes(":") ? 0.5 : 0); };
  const groups = [...new Set(nav.map((n) => n.group))].sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b));

  const upOf = (rel: string) => "../".repeat(rel.split("/").length - 1);
  const shell = (rel: string, title: string, body: string, ev: CitedMap = {}) => {
    const up = upOf(rel);
    const navHtml = groups.map((g) => `<div class="group">${esc(g)}</div>` + nav.filter((n) => n.group === g).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)).map((n) => `<a href="${up}${n.href}"${n.href === rel ? ' aria-current="page"' : ""}>${withCode(n.title)}</a>`).join("")).join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(plainText(title))} · ${esc(atlas.config.name)} atlas</title><link rel="stylesheet" href="${up}assets/kit.css"><link rel="stylesheet" href="${up}assets/site.css"><link rel="stylesheet" href="${up}assets/diagram.css"></head>
<body><div data-mount="menu"></div><div class="shell"><nav class="side" aria-label="Atlas"><div class="brand">${esc(atlas.config.name)} atlas</div><div class="meta">${short}${atlas.config.repoUrl ? ` · <a href="${esc(link.commit(head))}">commit</a>` : ""}</div>${navHtml}
<div class="theme" data-mount="theme"></div></nav>
<main>${body}</main></div>
${island(ev, "ev")}<script src="${up}assets/site.js"></script></body></html>`;
  };

  const evidence = (ev: CitedMap, p: string, a: number, b: number, claimText: string) => {
    const k = `${p}#L${a}-L${b}`;
    if (!ev[k]) {
      const L = (lines(p) ?? []).slice(a - 1, b);
      ev[k] = { path: p, start: a, end: b, lines: L.slice(0, MAX_LINES), cut: Math.max(0, L.length - MAX_LINES), gh: link.file(p, a, b), claims: [], sha: "" };
    }
    if (claimText && ev[k].claims.length < 3 && !ev[k].claims.includes(claimText)) ev[k].claims.push(claimText);
    return k;
  };
  const cite: CiteChip = (ev, { path: p, start, end, sha256 }, claimText) => {
    const k = evidence(ev, p, start, end, claimText);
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

  const renderMarkdown = (md: string, rel: string, slug: string) => {
    const ev: CitedMap = {};
    let n = 0;
    const body = markdownLines(md).map(({ line, prose }) => {
      if (!prose) return line;
      line = line.replace(EMBED_RE, (_, caption: string, kind: string, arg: string) => `\n\n<div class="embed">${embedders[kind]!(r, { arg, caption, up: upOf(rel), ev })}</div>\n\n`);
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

  const r: SiteRender = {
    atlas, head, link, pages, claims, pageAudits, lines, shell, renderMarkdown, cite, evidence,
    has: (rel) => linked.has(rel),
    drawn: (id, title, laid, ev) => drawFigure(id, title, laid, (x) => evidence(ev, x.path, x.start, x.end, x.text)),
  };

  const files: [string, string][] = [];
  for (const p of pages) {
    const rel = `${p.slug === "index" ? "home-page" : p.slug}.html`;
    const { html, ev } = renderMarkdown(p.body, rel, p.slug);
    const own = claims.filter((c) => c.page === p.slug);
    const audited = pageAudits(p.slug);
    const meta = `<div class="pagemeta"><span>${own.length} claims</span>${audited.length ? `<span>${describeAudits(audited)}</span><span data-mount="badges"></span>` : ""}${refresh ? `<span>${refresh.stale.filter((s) => s.page === p.slug).length} stale at ${refresh.to.slice(0, 8)}</span>` : ""}<span>commit ${short}</span></div>`;
    files.push([rel, shell(rel, p.title, `<article class="prose">${own.length ? meta : ""}${html}</article>`, ev)]);
  }
  for (const p of parts) if (p.render) files.push(...p.render(r));

  {
    const ev: CitedMap = {};
    const rows = claims.map((c) => {
      const cites = c.evidence.filter((e) => "path" in e).map((e) => cite(ev, e, "")).join(" ");
      const stale = refresh?.stale.some((s) => s.id === c.id);
      const note = auditOf.get(c.id)?.note;
      const pageHref = hrefOf[c.kind]?.(c) ?? null;
      return `<tr><td>${pageHref ? `<a href="${pageHref}">${esc(c.id)}</a>` : esc(c.id)}</td><td>${esc(c.claim.slice(0, 300))}${note ? `<div class="ui-caption">${esc(note)}</div>` : ""}</td><td>${cites}</td><td>${badge(c)}${stale ? ' <span class="marker">stale</span>' : ""}</td></tr>`;
    }).join("");
    const cited = claims.filter((c) => c.evidence.length).length;
    const body = `<article class="prose" style="max-width:none"><h1>All claims and verdicts</h1>
<div class="stats"><div class="stat"><div class="v">${cited}</div><div class="l">cited claims</div></div><div class="stat"><div class="v">${claims.length - cited}</div><div class="l">uncited claims</div></div>${VERDICTS.map((v) => `<div class="stat"><div class="v">${allAudits.verdicts[v]}</div><div class="l">audited ${v}</div></div>`).join("")}${refresh ? `<div class="stat"><div class="v">${refresh.stale.length}</div><div class="l">stale at ${refresh.to.slice(0, 8)}</div></div>` : ""}</div>
<div class="filter" data-mount="filter" data-table="claims-table" data-placeholder="Filter claims"></div>
<table class="claims-table" id="claims-table"><thead><tr><th>Claim</th><th>Text</th><th>Evidence</th><th>Verdict</th></tr></thead><tbody>${rows}</tbody></table></article>`;
    files.push(["claims.html", shell("claims.html", "All claims", body, ev)]);
  }

  {
    const home = bySlug.get("index") ?? bySlug.get("overview");
    let intro = "", ev: CitedMap = {};
    if (home) ({ html: intro, ev } = renderMarkdown(home.body, "index.html", home.slug));
    const card = (href: string, t: string, s: string) => `<a class="card" href="${href}"><span class="t">${withCode(t)}</span><span class="s">${withCode(s)}</span></a>`;
    const wiki = pages.filter((p) => p.kind === "wiki");
    const cards = [
      ...pages.filter((p) => p !== home && p.meta.featured).map((p) => ({ order: 10, href: `${p.slug}.html`, title: p.meta.navTitle ?? p.title, sub: p.meta.summary ?? p.group })),
      ...parts.flatMap((p) => p.cards ?? []),
      ...(wiki.length ? [{ order: 80, href: `${wiki[0]!.slug}.html`, title: "Wiki", sub: `${wiki.length} pages, one per subsystem` }] : []),
      { order: 100, href: "claims.html", title: "Claims and verdicts", sub: `${claims.length} claims${audits.length ? `, ${audits.length} audited` : ""}` },
    ].sort((a, b) => a.order - b.order);
    const pictures = parts.flatMap((p) => p.pictures ?? []).sort((a, b) => a.order - b.order).map((p) => p.render(r, ev)).join("");
    const trust = `<p class="ui-caption">${claims.length} claims checked against commit <code>${short}</code>${audits.length ? `; ${describeAudits(audits)}` : ""}${refresh ? `; ${refresh.stale.length} stale at ${refresh.to.slice(0, 8)}` : ""}.</p>`;
    const body = `<article class="prose" style="max-width:none">${home ? "" : `<h1>${esc(atlas.config.name)} atlas</h1>`}${intro ? `<div style="max-width:76ch">${intro}</div>` : ""}${pictures}<h2>Explore</h2><div class="cards">${cards.map((c) => card(c.href, c.title, c.sub)).join("")}</div>${trust}</article>`;
    files.push(["index.html", shell("index.html", "Home", body, ev)]);
  }
  return { files };
}
