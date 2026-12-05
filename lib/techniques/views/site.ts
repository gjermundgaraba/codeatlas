import path from "node:path";
import * as Effect from "effect/Effect";
import { listFiles, readText } from "../../core/io.ts";
import { esc } from "../../core/text.ts";
import { diagramFigure } from "../../core/html.ts";
import { layoutGraph, themedBox, themedLine, type CodeRef, type Graph } from "../../core/figure.ts";
import { loadDiagrams, type ParsedDiagram } from "./diagram.ts";
import type { SiteLoad, SitePart } from "../technique.ts";

export const viewsSite = ({ atlas, embeds }: SiteLoad) => Effect.gen(function* () {
  const dir = atlas.content("views");
  const html = yield* Effect.forEach(yield* listFiles(dir, ".html"), (f) => Effect.map(readText(f), (text) => ({ name: path.basename(f), text })));
  const diagrams = new Map(yield* Effect.forEach((yield* loadDiagrams(atlas)).flatMap((d) => (d.value && !d.problems.length ? [{ id: d.id, d: d.value }] : [])), ({ id, d }) =>
    Effect.map(layoutGraph(diagramGraph(d)), (laid) => [id, { d, laid }] as const)));
  const embedded = embeds("view").filter((e) => e.page);
  return {
    summary: `${html.length + diagrams.size} views`,
    embeds: {
      view: (r, { arg, caption, up, ev }) => {
        const dg = diagrams.get(arg);
        if (dg) return diagramFigure(dg.d.title, r.drawn(`view-${arg}`, dg.d.title, dg.laid, ev), caption || dg.d.caption || "");
        return `<iframe class="view" src="${up}views/${esc(arg)}.html" title="${esc(caption || arg)}" loading="lazy"></iframe>${caption ? `<p class="ui-caption">${esc(caption)}</p>` : ""}`;
      },
    },
    claimHref: { view: (c) => { const e = embedded.find((e) => `view/${e.arg}` === c.page); return e ? `${e.slug}.html` : null; } },
    render: () => html.map(({ name, text }) => {
      const full = /<html[\s>]/i.test(text) ? text : `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="../assets/kit.css"><style>body{padding:2px 2px 8px;background:transparent}</style></head><body>${text}<script src="../assets/kit.js"></script></body></html>`;
      return [`views/${name}`, full];
    }),
  } satisfies SitePart<"view">;
});

const diagramGraph = (d: ParsedDiagram): Graph<CodeRef> => ({
  boxes: d.nodes.map((n) => ({ id: n.id, title: n.label, sub: n.sub, paint: themedBox(n.highlight), ref: n.ref && { ...n.ref, text: n.label } })),
  arrows: d.edges.map((e) => ({ from: e.from, to: e.to, label: e.label, line: e.dashed ? "dashed" : "solid", color: themedLine(e.highlight), ref: e.ref && { ...e.ref, text: e.label } })),
});
