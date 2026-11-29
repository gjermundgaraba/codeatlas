// Question-shaped views of the facts in the site: the Explore page (pick a thing, pick a question, get
// the answer with file:line evidence), the layered dependency matrix, and `query:` embeds that pin one
// answer in a page. Every answer comes from query-core.ts, the same code `atlas query` runs; the site
// ships it as assets/query-core.mjs together with the facts (data/explore.json) and the analysed
// sources (data/src/<path>.txt, read lazily for the evidence popovers).
//
//   ![Who provides the outbox](query:who-provides?thing=Outbox)
//   ![How a request reaches the database](query:path?thing=handleRequest&to=SqlClient)
//   ![Users of billing](query:uses?thing=module:apps/api/src/billing&types=1)
//
// Parameters: thing (or from), to, focus; options types, tests, depth, limit. `atlas check` runs every
// embed and reports one that no longer resolves, is ambiguous, or comes back empty.
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { ROOT, esc } from "./util.ts";
import { QUESTION, answerHtml, ask, buildIndex, cliLine, levels, packFacts } from "./query-core.ts";
import { loadFacts } from "./query.ts";

export const QUERY_EMBED_RE = /!\[([^\]]*)\]\(query:([^)\s]+)\)/g;
const PARAMS = new Set(["thing", "to", "focus"]), OPTS = new Set(["types", "tests", "depth", "limit"]);

export function parseQueryEmbed(arg) {
  const [q, qs = ""] = arg.split("?");
  const params = {}, opts = {}, unknown = [];
  for (const [k0, v] of new URLSearchParams(qs)) {
    const k = k0 === "from" ? "thing" : k0;
    if (PARAMS.has(k)) params[k] = v;
    else if (OPTS.has(k)) opts[k] = v === "" || v === "1" || v === "true" ? true : v === "0" || v === "false" ? false : v;
    else unknown.push(k0);
  }
  return { q, params, opts, unknown };
}

const exploreHref = (q, params, opts) => {
  const u = new URLSearchParams({ q, ...params });
  for (const [k, v] of Object.entries(opts)) if (v) u.set(k, v === true ? "1" : v);
  return `explore.html?${u}`;
};

/** Problems with the `query:` embeds in pages (run by `atlas check`). */
export function checkQueryEmbeds(atlas, pages) {
  const problems = [];
  let ix = null;
  for (const page of pages) {
    let fence = false;
    page.body.split("\n").forEach((line, li) => {
      if (/^\s*```/.test(line)) { fence = !fence; return; }
      if (fence) return;
      for (const m of line.matchAll(QUERY_EMBED_RE)) {
        const where = `${page.slug}:${li + 1 + page.bodyOffset}: query:${m[2]}`;
        const e = parseQueryEmbed(m[2]);
        const spec = QUESTION[e.q];
        if (!spec) { problems.push(`${where}: unknown question ${e.q} (use ${Object.keys(QUESTION).join(", ")})`); continue; }
        if (e.unknown.length) problems.push(`${where}: unknown parameter ${e.unknown.join(", ")}`);
        const missing = spec.args.filter((k) => !e.params[k]);
        if (missing.length) { problems.push(`${where}: needs ${missing.join(" and ")}`); continue; }
        ix ??= buildIndex(loadFacts(atlas));
        const a = ask(ix, e.q, e.params, e.opts);
        if (a.error) problems.push(`${where}: ${a.error.split("\n")[0]}`);
        else if (a.empty) problems.push(`${where}: the pinned answer is empty (${a.summary || "nothing found"})`);
      }
    });
  }
  return problems;
}

/** Site side: nav entries, home cards, the two pages and their data, and the embed renderer. */
export function exploreSite(atlas, { link, lines }) {
  let ix = null;
  const index = () => (ix ??= buildIndex(loadFacts(atlas)));
  const css = (up) => `<link rel="stylesheet" href="${up}assets/explore.css">`;

  // Evidence for one answer part: a reference line shows a few lines around it, a declaration its head.
  const span = ({ file, line, end, decl }) => {
    const n = (lines(file) ?? []).length || line;
    return decl ? [line, Math.min(end ?? line, line + 40, n)] : [Math.max(1, line - 3), Math.min(n, line + 5)];
  };

  function embed(arg, caption, up, evidence) {
    const e = parseQueryEmbed(arg);
    const ixx = index();
    const a = QUESTION[e.q] ? ask(ixx, e.q, e.params, e.opts) : { error: `unknown question ${e.q}` };
    const cite = (ev, label) => {
      const [s, t] = span(ev);
      const [k, payload] = evidence(ev.file, s, t);
      if (!ev.decl) payload.hl = ev.line;
      return `<a class="cite" tabindex="0" href="${esc(payload.gh)}" data-k="${esc(k)}">${esc(label ?? `${path.posix.basename(ev.file)}:${ev.line}`)}</a>`;
    };
    const href = (thing) => up + exploreHref("uses", { thing }, {});
    const body = answerHtml(ixx, a, { cite, href });
    return `${css(up)}<figure class="qa qa-embed"><figcaption><span class="qa-cap">${esc(caption || a.title || e.q)}</span><a class="qa-open" href="${esc(up + exploreHref(e.q, e.params, e.opts))}">Open in Explore</a></figcaption>${a.title && caption ? `<p class="qa-q">${esc(a.title)}</p>` : ""}${body}<p class="qa-cli"><code>${esc(cliLine(e.q, e.params, e.opts))}</code></p></figure>`;
  }

  function write(shell, writeFile, out) {
    const facts = loadFacts(atlas);
    const head = fs.readFileSync(atlas.facts("head.txt"), "utf8").trim();
    fs.writeFileSync(path.join(out, "assets/query-core.mjs"), stripTypeScriptTypes(fs.readFileSync(path.join(ROOT, "lib/query-core.ts"), "utf8")));
    const data = { name: atlas.config.name, head, repoUrl: atlas.config.repoUrl ?? "", levels: levels(index()), ...packFacts(facts) };
    writeFile("data/explore.json", JSON.stringify(data));
    for (const f of Object.keys(facts.files)) {
      const L = lines(f);
      if (L) writeFile(`data/src/${f}.txt`, L.join("\n"));
    }
    const intro = `<p class="ui-muted qx-lede">Answers come from <code>facts/</code> at <code>${esc(head.slice(0, 8))}</code>, computed in this page by the same code as <code>atlas query</code>. Hover a <span class="cite-like">file:line</span> chip for the code.</p>`;
    writeFile("explore.html", shell("explore.html", "explore.html", "Explore", `${css("")}<article class="prose qx" style="max-width:none"><h1>Explore</h1>${intro}
<div class="qx-form">
  <div class="qx-pick"><label for="qx-thing">About</label><div class="qx-combo"><input id="qx-thing" type="search" autocomplete="off" spellcheck="false" placeholder="A declaration, file, module, service or external" role="combobox" aria-expanded="false" aria-controls="qx-sugg"><div id="qx-sugg" class="qx-sugg" role="listbox"></div></div></div>
  <div class="qx-questions" id="qx-questions" role="radiogroup" aria-label="Question"></div>
  <div class="qx-pick" id="qx-to-row" hidden><label for="qx-to">Target</label><div class="qx-combo"><input id="qx-to" type="search" autocomplete="off" spellcheck="false" placeholder="The other thing" role="combobox" aria-expanded="false" aria-controls="qx-sugg-to"><div id="qx-sugg-to" class="qx-sugg" role="listbox"></div></div></div>
  <div class="qx-pick" id="qx-focus-row" hidden><label for="qx-focus">Words</label><input id="qx-focus" type="search" placeholder="e.g. retry backoff"></div>
  <div class="qx-opts" id="qx-opts"><label data-o="types"><input type="checkbox" id="qx-types"> count type-only references</label><label data-o="tests"><input type="checkbox" id="qx-tests"> include tests</label><label data-o="depth">depth <input type="number" id="qx-depth" min="1" max="99" placeholder="all"></label></div>
</div>
<section id="qx-answer" class="qa" aria-live="polite"><p class="ui-muted">Loading the facts…</p></section>
<p class="qa-cli" id="qx-cli"></p>
<div id="qx-start"></div>
</article><script type="module" src="assets/explore.js"></script>`));
    writeFile("matrix.html", shell("matrix.html", "matrix.html", "Dependency matrix", `${css("")}<article class="prose dsm-page" style="max-width:none"><h1>Dependency matrix</h1>
<p class="ui-muted qx-lede">Row uses column. Rows are ordered by layer, lowest first, so in a layered codebase every mark sits below the diagonal. Marks above it point upward and break the layering; a cycle is a square block on the diagonal. Click a cell for the edges behind it.</p>
<div class="dsm-bar"><div class="dsm-levels" id="dsm-levels" role="radiogroup" aria-label="Level"></div><label><input type="checkbox" id="dsm-tests"> include tests</label><span class="dsm-legend"><span class="sw v"></span>value references <span class="sw t"></span>type-only <span class="sw up"></span>upward <span class="sw cy"></span>cycle</span></div>
<p class="dsm-stats" id="dsm-stats"></p>
<div class="dsm-scroll"><div id="dsm" class="dsm"><p class="ui-muted">Loading the facts…</p></div></div>
</article><aside class="dsm-sheet" id="dsm-sheet" hidden><header><b id="dsm-sheet-title"></b><button class="ui-btn outline sm" id="dsm-close">Close</button></header><div class="qa" id="dsm-detail"></div></aside><script type="module" src="assets/matrix.js"></script>`));
  }

  const cards = (card) => [card("explore.html", "Explore", "Who uses this, who provides it, what breaks if it changes, how does it reach that"), card("matrix.html", "Dependency matrix", "Modules by layer: upward dependencies and cycles at a glance")];
  const factsLinks = `<p>Ask about one thing on <a href="explore.html">Explore</a>, or see every dependency between modules at once in the <a href="matrix.html">dependency matrix</a>.</p>`;
  return { embed, write, cards, factsLinks, nav: [["Architecture", "explore.html", "Explore", 21], ["Architecture", "matrix.html", "Dependency matrix", 22]] };
}
