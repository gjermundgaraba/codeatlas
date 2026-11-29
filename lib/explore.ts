//   ![Who provides the outbox](query:who-provides?thing=Outbox)
//   ![How a request reaches the database](query:path?thing=handleRequest&to=SqlClient)
//   ![Users of billing](query:uses?thing=module:apps/api/src/billing&types=1)
//
// Parameters: thing (or from), to, focus; options types, tests, depth, limit. `atlas check` runs every
// embed and reports one that no longer resolves, is ambiguous, or comes back empty.
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Html, HtmlServer } from "@effect/ui/html";
import { writeText, type Atlas } from "./io.ts";
import { esc } from "./util.ts";
import { QUESTION, ask, buildIndex, cliLine, levels, packFacts, type Answer, type Index, type IndexFacts, type Params } from "./query-core.ts";
import { AnswerView, type Cite, type Evidence } from "./answer-view.ts";
import { markdownLines, type Page } from "./content.ts";

export const QUERY_EMBED_RE = /!\[([^\]]*)\]\(query:([^)\s]+)\)/g;
const PARAMS = new Set(["thing", "to", "focus"]), OPTS = new Set(["types", "tests", "depth", "limit"]);

export function parseQueryEmbed(arg: string) {
  const [q, qs = ""] = arg.split("?");
  const params: Params = {}, opts: Record<string, string | boolean> = {}, unknown: string[] = [];
  for (const [k0, v] of new URLSearchParams(qs)) {
    const k = k0 === "from" ? "thing" : k0;
    if (PARAMS.has(k)) params[k] = v;
    else if (OPTS.has(k)) opts[k] = v === "" || v === "1" || v === "true" ? true : v === "0" || v === "false" ? false : v;
    else unknown.push(k0);
  }
  return { q, params, opts, unknown };
}

const exploreHref = (q: string, params: Params, opts: Record<string, string | boolean>) => {
  const u = new URLSearchParams({ q, ...(params as Record<string, string>) });
  for (const [k, v] of Object.entries(opts)) if (v) u.set(k, v === true ? "1" : v);
  return `explore.html?${u}`;
};

/** Problems with the `query:` embeds in pages (run by `atlas check`). */
export function checkQueryEmbeds(facts: Required<IndexFacts>, pages: Page[]) {
  const problems: string[] = [];
  let ix: Index | null = null;
  for (const page of pages) {
    markdownLines(page.body).forEach(({ line, prose }, li) => {
      if (!prose) return;
      for (const m of line.matchAll(QUERY_EMBED_RE)) {
        const where = `${page.slug}:${li + 1 + page.bodyOffset}: query:${m[2]}`;
        const e = parseQueryEmbed(m[2]);
        const spec = QUESTION[e.q];
        if (!spec) { problems.push(`${where}: unknown question ${e.q} (use ${Object.keys(QUESTION).join(", ")})`); continue; }
        if (e.unknown.length) problems.push(`${where}: unknown parameter ${e.unknown.join(", ")}`);
        const missing = spec.args.filter((k) => !e.params[k]);
        if (missing.length) { problems.push(`${where}: needs ${missing.join(" and ")}`); continue; }
        ix ??= buildIndex(facts);
        const a = ask(ix, e.q, e.params, e.opts);
        if (a.error !== undefined) problems.push(`${where}: ${a.error.split("\n")[0]}`);
        else if (a.empty) problems.push(`${where}: the pinned answer is empty (${a.summary || "nothing found"})`);
      }
    });
  }
  return problems;
}

/** Site side: nav entries, home cards, the two pages and their data, and the embed renderer. */
type Register = (file: string, start: number, end: number) => [string, { gh: string; hl?: number }];
export function exploreSite(atlas: Atlas, facts: Required<IndexFacts>, head: string) {
  const ix = buildIndex(facts);
  const css = (up: string) => `<link rel="stylesheet" href="${up}assets/explore.css">`;

  // Evidence for one answer part: a reference line shows a few lines around it, a declaration its head.
  const span = ({ file, line = 1, end, decl }: Evidence, lines: (p: string) => string[] | null) => {
    const n = (lines(file) ?? []).length || line;
    return decl ? [line, Math.min(end ?? line, line + 40, n)] : [Math.max(1, line - 3), Math.min(n, line + 5)];
  };

  function embed(arg: string, caption: string, up: string, register: Register, lines: (p: string) => string[] | null) {
    const e = parseQueryEmbed(arg);
    const a: Answer = QUESTION[e.q] ? ask(ix, e.q, e.params, e.opts) : { q: e.q, error: `unknown question ${e.q}`, choices: [] };
    const cite: Cite = (ev) => {
      const [s = 1, t = 1] = span(ev, lines);
      const [k, payload] = register(ev.file, s, t);
      if (!ev.decl && ev.line != null) payload.hl = ev.line;
      return { href: payload.gh, "data-k": k };
    };
    const href = (thing: string) => up + exploreHref("uses", { thing }, {});
    const title = a.error === undefined ? a.title : "";
    const Embed = Html.component({ name: "QueryEmbed", model: Schema.Struct({}), message: Schema.Never }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => h.figure.class("qa qa-embed").children(
        h.figcaption.children(h.span.class("qa-cap").children(caption || title || e.q), h.a.class("qa-open").attr("href", up + exploreHref(e.q, e.params, e.opts)).children("Open in Explore")),
        title && caption ? h.p.class("qa-q").children(title) : "",
        ...AnswerView(h, ix, a, { cite, href }),
        h.p.class("qa-cli").children(h.code(cliLine(e.q, e.params, e.opts))),
      ),
    });
    return css(up) + Effect.runSync(HtmlServer.renderToHtml(Embed, {}, { budget: 0 })).html;
  }

  const write = (shell: (rel: string, current: string, title: string, body: string) => string, lines: (p: string) => string[] | null, out: string) => Effect.gen(function* () {
    const writeFile = (rel: string, text: string) => writeText(path.join(out, rel), text);
    const data = { name: atlas.config.name, head, repoUrl: atlas.config.repoUrl ?? "", levels: levels(ix), ...packFacts(facts) };
    yield* writeFile("data/explore.json", JSON.stringify(data));
    yield* Effect.forEach(Object.keys(facts.files), (f) => { const L = lines(f); return L ? writeFile(`data/src/${f}.txt`, L.join("\n")) : Effect.void; }, { concurrency: 16, discard: true });
    const intro = `<p class="ui-muted qx-lede">Answers come from <code>facts/</code> at <code>${esc(head.slice(0, 8))}</code>, computed in this page by the same code as <code>atlas query</code>. Hover a <span class="cite-like">file:line</span> chip for the code.</p>`;
    yield* writeFile("explore.html", shell("explore.html", "explore.html", "Explore", `${css("")}<article class="prose qx" style="max-width:none"><h1>Explore</h1>${intro}<div data-mount="explore"><p class="ui-muted">Loading the facts…</p></div>
</article>`));
    yield* writeFile("matrix.html", shell("matrix.html", "matrix.html", "Dependency matrix", `${css("")}<article class="prose dsm-page" style="max-width:none"><h1>Dependency matrix</h1>
<p class="ui-muted qx-lede">Row uses column. Rows are ordered by layer, lowest first, so in a layered codebase every mark sits below the diagonal. Marks above it point upward and break the layering; a cycle is a square block on the diagonal. Click a cell for the edges behind it.</p>
<div data-mount="matrix"><p class="ui-muted">Loading the facts…</p></div>
</article>`));
  });

  const cards = (card: (href: string, title: string, sub: string) => string) => [card("explore.html", "Explore", "Who uses this, who provides it, what breaks if it changes, how does it reach that"), card("matrix.html", "Dependency matrix", "Modules by layer: upward dependencies and cycles at a glance")];
  const factsLinks = `<p>Ask about one thing on <a href="explore.html">Explore</a>, or see every dependency between modules at once in the <a href="matrix.html">dependency matrix</a>.</p>`;
  return { embed, write, cards, factsLinks, nav: [["Architecture", "explore.html", "Explore", 21], ["Architecture", "matrix.html", "Dependency matrix", 22]] as [string, string, string, number][] };
}
