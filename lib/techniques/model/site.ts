import path from "node:path";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { flattenMarkdownOrString, type LayoutedView } from "likec4/core/types";
import { CITE_RE, citation, citedRange } from "../../claims/citations.ts";
import { likec4, listFiles, readJSON, readText, remove, writeText } from "../../core/io.ts";
import { esc, q } from "../../core/text.ts";
import { linker } from "../../core/labels.ts";
import { drawFigure, layoutGraph } from "../../core/figure.ts";
import { figure, withCode } from "../../core/html.ts";
import { modelGraph, modelStyles, viewerLayout } from "./views.ts";
import type { ModelChecked } from "./check.ts";
import type { SiteLoad, SitePart, SiteRender } from "../technique.ts";

export const modelSite = ({ atlas, out, facts }: SiteLoad, checked: ModelChecked) => Effect.gen(function* () {
  const loaded = checked !== null && checked.skipped === null;
  const likec4Model = loaded ? yield* readJSON(atlas.build("likec4-model.json")) : null;
  const mdir = atlas.content("model"), src = atlas.build("model-src");
  const styles = likec4Model && modelStyles(likec4Model);
  const views = styles ? Object.values<LayoutedView>(likec4Model.views) : [];
  if (styles) {
    yield* remove(src);
    for (const f of yield* listFiles(mdir)) yield* writeText(path.join(src, path.relative(mdir, f)), yield* readText(f));
    if (atlas.config.repoUrl) yield* writeText(path.join(src, "links.generated.c4"), modelLinks(likec4Model, linker(atlas.config.repoUrl, facts.head)));
    for (const v of views) yield* writeText(path.join(src, ".likec4", `${v.id}.likec4.snap`), JSON.stringify(yield* viewerLayout(v, styles)));
  }
  const modelViews = yield* Effect.forEach(views, (v) => Effect.map(layoutGraph(modelGraph(v, styles!)), (laid) => ({ id: v.id, title: v.title ?? v.id, description: flattenMarkdownOrString(v.description) ?? "", laid })));
  const viewerOk = loaded && (yield* Effect.gen(function* () {
    const r = yield* likec4(["build", src, "-o", path.join(out, "model"), "--base", "./", "--use-hash-history", "--title", `${atlas.config.name} architecture`]);
    if (r.code !== 0) yield* Console.error(`atlas: likec4 build failed; the model page will list views without the viewer\n` + (r.stderr || r.stdout).slice(-800));
    return r.code === 0;
  }));
  if (viewerOk) {
    const viewer = path.join(out, "model", "index.html");
    yield* writeText(viewer, (yield* readText(viewer)).replace("</head>", `<link rel="stylesheet" href="../assets/viewer.css"></head>`));
  }
  const viewerHref = (id: string) => (viewerOk ? `model/index.html#/view/${encodeURIComponent(id)}/` : "#");
  const modelFigure = (id: string, caption: string, up: string) => {
    const v = modelViews.find((v) => v.id === id);
    if (!v) return `<div class="cards"><a class="card" href="${up}${viewerHref(id)}"><span class="t">${esc(caption || id)}</span><span class="s">Open in the interactive model viewer</span></a></div>`;
    const open = viewerOk ? ` <a href="${up}${viewerHref(id)}">Open in the viewer</a>` : "";
    return figure(drawFigure(`mv-${v.id}`, v.title, v.laid, () => ""), `${withCode(caption || v.title)}.${open}`);
  };
  const shown = modelViews.length > 0 || viewerOk;
  const shape = modelViews.find((v) => v.id === "containers");
  const architecture = (r: SiteRender) => `<article class="prose"><h1>Architecture model</h1><p>One LikeC4 model, many views. Every element and relationship cites the code that backs it: the viewer links to it, except for deployment relations, whose citations are under <a href="claims.html">All claims and verdicts</a>. Containers come from the atlas's configuration, and components and their dependencies are generated${atlas.config.model?.componentsFrom === "units" ? " from the services, layers and entry points the code declares, grouped by folder" : " from the import graph"}; people, external systems, stores and deployment are hand-owned.</p>
${modelViews.filter((v) => v.id !== "index").map((v) => `<h2>${esc(v.title)}</h2>${v.description ? `<p>${esc(v.description)}</p>` : ""}${modelFigure(v.id, v.title, "")}`).join("")}
${r.has("reflexion.html") ? `<p><a href="reflexion.html">Declared vs actual</a> compares the hand-owned relations with the dependencies in the code.</p>` : ""}
${viewerOk ? "" : `<p class="marker">The interactive viewer did not build; see the build log.</p>`}</article>`;
  return {
    summary: `viewer ${viewerOk ? "ok" : "absent"}`,
    nav: shown ? [{ group: "Architecture", href: "architecture.html", title: "Architecture model", order: 10 }] : [],
    cards: modelViews.length ? [{ order: 30, href: "architecture.html", title: "Architecture model", sub: `${modelViews.length} views, every item with evidence` }] : [],
    pictures: shape ? [{ order: 10, render: () => `<h2>The system</h2>${modelFigure(shape.id, shape.title, "")}` }] : [],
    embeds: { model: (_, { arg, caption, up }) => modelFigure(arg, caption, up) },
    claimHref: { model: () => "architecture.html" },
    render: (r) => shown ? [["architecture.html", r.shell("architecture.html", "Architecture model", architecture(r))]] : [],
  } satisfies SitePart<"model">;
});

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
