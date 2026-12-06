import * as Effect from "effect/Effect";
import { exists, readText, type Atlas } from "../../core/io.ts";
import { esc } from "../../core/text.ts";
import { bars, marked } from "../../core/html.ts";
import { readFact, readOptionalFact } from "../../facts/load.ts";
import { clustered } from "../../facts/schema.ts";
import type { CheckContext, SiteLoad, SitePart } from "../technique.ts";

const CHARTS = ["hotspots", "coupling", "clusters", "modules"] as const;
type Chart = (typeof CHARTS)[number];

export const checkCharts = (ctx: CheckContext) => Effect.sync(() => {
  for (const e of ctx.embeds("chart")) if (!(CHARTS as readonly string[]).includes(e.arg)) ctx.problem(e.file, `${e.at}: chart:${e.arg} is not a chart; use ${CHARTS.join(", ")}`);
});

const loadChartFacts = (atlas: Atlas) => Effect.all({ hot: readFact(atlas, "hotspots"), coup: readFact(atlas, "coupling"), clusters: readOptionalFact(atlas, "clusters"), modules: readFact(atlas, "modules"), gs: readFact(atlas, "git-summary") });
type ChartFacts = Effect.Success<ReturnType<typeof loadChartFacts>>;

export const chartsSite = ({ atlas }: SiteLoad) => Effect.gen(function* () {
  const facts = yield* loadChartFacts(atlas);
  const summary = (yield* exists(atlas.facts("SUMMARY.md"))) ? yield* readText(atlas.facts("SUMMARY.md")) : "";
  return {
    groups: { Architecture: 4 },
    nav: [{ group: "Architecture", href: "facts.html", title: "Structure and history", order: 20 }],
    cards: [{ order: 40, href: "facts.html", title: "Structure and history", sub: "Hotspots, co-change coupling, clusters vs folders" }],
    embeds: { chart: (_, { arg, caption }) => chart(arg, facts, caption) },
    render: (r) => {
      const sum = summary ? marked.parse(summary.replace(/^# .*\n/, "")) as string : "";
      const ask = r.has("explore.html") ? `<h2>Ask the graph</h2><p>Ask about one thing on <a href="explore.html">Explore</a>, or see every dependency between modules at once in the <a href="matrix.html">dependency matrix</a>.</p>` : "";
      const body = `<article class="prose"><h1>Structure and history</h1><p>Computed by <code>atlas analyze</code> from the import graph and git history; no model wrote any of it.${r.has("reflexion.html") ? ` <a href="reflexion.html">Declared vs actual</a> checks the architecture model against these dependencies.` : ""}</p>
${CHARTS.map((k) => `<h2>${CHART_VIEWS[k].title}</h2>${chart(k, facts)}`).join("")}${ask}<h2>Summary</h2>${sum}</article>`;
      return [["facts.html", r.shell("facts.html", "Structure and history", body)]];
    },
  } satisfies SitePart<"chart">;
});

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
