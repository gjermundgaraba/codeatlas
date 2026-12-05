import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Html, HtmlServer } from "@effect/ui/html";
import type { EmbedArgs, SiteLoad, SitePart, SiteRender } from "../technique.ts";
import { esc } from "../../core/text.ts";
import { askQuestion, buildIndex, cliLine, exploreHref, levels, parseQueryEmbed, type Answer, type ExploreData, packFacts } from "./core.ts";
import { CodeView } from "../../core/code-view.ts";
import { citeSpan, type Cite, AnswerView } from "./answer-view.ts";

export const querySite = ({ atlas, facts }: SiteLoad) => Effect.sync(() => {
  const head = facts.head;
  const ix = buildIndex(facts);
  const css = (up: string) => `<link rel="stylesheet" href="${up}assets/explore.css">`;

  function embed(r: SiteRender, { arg, caption, up, ev }: EmbedArgs) {
    const e = parseQueryEmbed(arg);
    const a: Answer = askQuestion(ix, e);
    const cite: Cite = (c) => {
      const [s, t] = citeSpan(c, (r.lines(c.file) ?? []).length || (c.line ?? 1) + 5);
      const k = r.evidence(ev, c.file, s, t, "");
      if (!c.decl && c.line != null) ev[k]!.hl = c.line;
      return { href: ev[k]!.gh, "data-k": k };
    };
    const href = (thing: string) => up + exploreHref({ q: "uses", thing });
    const title = a.error === undefined ? a.title : "";
    const Embed = Html.component({ name: "QueryEmbed", model: Schema.Struct({}), message: Schema.Never }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => h.figure.class("qa qa-embed").children(
        h.figcaption.children(h.span.class("qa-cap").children(caption || title || e.q), h.a.class("qa-open").attr("href", up + exploreHref(e)).children("Open in Explore")),
        title && caption ? h.p.class("qa-q").children(title) : "",
        ...AnswerView(h, ix, a, { cite, href }),
        h.p.class("qa-cli").children(CodeView(h, cliLine(e))),
      ),
    });
    return css(up) + Effect.runSync(HtmlServer.renderToHtml(Embed, {}, { budget: 0 })).html;
  }

  const render = (r: SiteRender): [string, string][] => {
    const data: ExploreData = { name: atlas.config.name, head, repoUrl: atlas.config.repoUrl ?? "", levels: levels(ix), ...packFacts(facts) };
    const sources = Object.keys(facts.files).flatMap((f): [string, string][] => { const L = r.lines(f); return L ? [[`data/src/${f}.txt`, L.join("\n")]] : []; });
    const intro = `<p class="ui-muted qx-lede">Answers come from <code>facts/</code> at <code>${esc(head.slice(0, 8))}</code>, computed in this page by the same code as <code>atlas query</code>. Hover a <span class="cite-like">file:line</span> chip for the code.</p>`;
    return [
      ["data/explore.json", JSON.stringify(data)],
      ...sources,
      ["explore.html", r.shell("explore.html", "Explore", `${css("")}<article class="prose qx" style="max-width:none"><h1>Explore</h1>${intro}<div data-mount="explore"><p class="ui-muted">Loading the facts…</p></div>
</article>`)],
      ["matrix.html", r.shell("matrix.html", "Dependency matrix", `${css("")}<article class="prose dsm-page" style="max-width:none"><h1>Dependency matrix</h1>
<p class="ui-muted qx-lede">Row uses column. Rows are ordered by layer, lowest first, so in a layered codebase every mark sits below the diagonal. Marks above it point upward and break the layering; a cycle is a square block on the diagonal. Click a cell for the edges behind it.</p>
<div data-mount="matrix"><p class="ui-muted">Loading the facts…</p></div>
</article>`)],
    ];
  };

  return {
    read: Object.keys(facts.files),
    nav: [{ group: "Architecture", href: "explore.html", title: "Explore", order: 21 }, { group: "Architecture", href: "matrix.html", title: "Dependency matrix", order: 22 }],
    cards: [
      { order: 70, href: "explore.html", title: "Explore", sub: "Who uses this, who provides it, what breaks if it changes, how does it reach that" },
      { order: 70, href: "matrix.html", title: "Dependency matrix", sub: "Modules by layer: upward dependencies and cycles at a glance" },
    ],
    embeds: { query: embed },
    render,
  } satisfies SitePart<"query">;
});
