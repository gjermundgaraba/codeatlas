import * as Effect from "effect/Effect";
import { esc } from "../../core/text.ts";
import { describeAudits } from "../../claims/claims.ts";
import { diagramFigure, island, withCode } from "../../core/html.ts";
import { layoutSequence, themedBox, type CodeRef, type Graph } from "../../core/figure.ts";
import { type WalkthroughSpec, walkthroughLanes, type WalkthroughFile, type WalkthroughNode } from "./schema.ts";
import { loadWalkthroughs } from "./load.ts";
import type { SiteLoad, SitePart, SiteRender } from "../technique.ts";
import type { CitedMap } from "../../core/labels.ts";

export const walkthroughSite = ({ atlas }: SiteLoad) => Effect.gen(function* () {
  const walkthroughs = (yield* loadWalkthroughs(atlas)).flatMap(({ id, value }) => (value ? [{ id, spec: value, laid: layoutSequence(walkthroughGraph(value)) }] : []));
  const figure = (r: SiteRender, id: string, caption: string, up: string, ev: CitedMap) => {
    const w = walkthroughs.find((w) => w.id === id);
    if (!w) return `<p class="marker">missing walkthrough ${esc(id)}</p>`;
    return diagramFigure(w.spec.title, r.drawn(`wt-${id}`, w.spec.title, w.laid, ev), caption || w.spec.label || id, ` <a href="${up}walkthroughs/${esc(id)}.html">Step through the code</a>`);
  };
  const flows = [...walkthroughs].sort((a, b) => (a.spec.order ?? 100) - (b.spec.order ?? 100) || (a.spec.label ?? a.id).localeCompare(b.spec.label ?? b.id));
  return {
    summary: `${walkthroughs.length} walkthroughs`,
    nav: walkthroughs.map((w) => ({ group: "Flows", href: `walkthroughs/${w.id}.html`, title: w.spec.navTitle ?? w.spec.label ?? w.id, order: w.spec.order ?? 100 })),
    cards: walkthroughs.map((w) => ({ order: 20, href: `walkthroughs/${w.id}.html`, title: w.spec.label ?? w.id, sub: w.spec.title })),
    pictures: flows.length ? [{ order: 20, render: (r, ev) => `<h2>How work moves through it</h2>${flows.map((w) => figure(r, w.id, "", "", ev)).join("")}` }] : [],
    embeds: { walkthrough: (r, { arg, caption, up, ev }) => figure(r, arg, caption, up, ev) },
    claimHref: { walkthrough: (c) => `walkthroughs/${c.page.split("/")[1]}.html` },
    render: (r) => walkthroughs.map(({ id, spec: s }) => {
      const snippet = ({ path, lines: spans }: WalkthroughNode["code"][number]) => {
        const parts = spans.map(([a, b]) => (r.lines(path) ?? []).slice(a - 1, b ?? a).map((l, i) => [a + i, l.replace(/\t/g, "  ")] as const));
        const flat = parts.flat().map(([, l]) => l);
        const indent = Math.min(...flat.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length), 99);
        const rows: ([number, string] | null)[] = [];
        parts.forEach((p, i) => { if (i) rows.push(null); for (const [n, l] of p) rows.push([n, l.slice(indent === 99 ? 0 : indent)]); });
        const a = spans[0][0], b = spans.at(-1)![1] ?? a;
        return { ref: `${path}:${a}${b !== a ? `-${b}` : ""}`, rows, gh: r.link.file(path, a, b) };
      };
      const node = (n: WalkthroughNode) => ({ id: n.id, label: n.label, sub: n.sub, code: n.code.map(snippet), text: n.text, boundary: n.boundary });
      const steps = s.steps.map((st) => ({ ...node(st), out: st.out, branches: st.branches.map(node) }));
      const count = steps.length + steps.reduce((n, st) => n + st.branches.length, 0);
      const data: WalkthroughSpec = { title: s.title, sub: s.sub, background: s.background, intuition: s.intuition, omits: s.omits, steps, quiz: s.quiz };
      const audited = r.pageAudits(`walkthrough/${id}`);
      const footer = `<p class="ui-caption" style="margin-top: 16px">Snippets are read from ${esc(atlas.config.name)} at <code>${r.head.slice(0, 8)}</code>, and each of the ${count} boxes is checked against its lines by <code>atlas check</code>.${audited.length ? ` Verifier audits: ${describeAudits(audited)}.` : ""}</p>`;
      const rel = `walkthroughs/${id}.html`;
      return [rel, r.shell(rel, s.label ?? s.title, `<link rel="stylesheet" href="../assets/walkthrough.css"><h1>${withCode(s.label ?? s.title)}</h1><div class="wt"><div data-mount="walkthrough"></div>${footer}</div>${island(data, "wt-data")}`)] as [string, string];
    }),
  } satisfies SitePart<"walkthrough">;
});

const walkthroughGraph = (w: typeof WalkthroughFile.Type): Graph<CodeRef> => {
  const arrows = w.steps.map((st) => {
    const [{ path, lines: [[start, end = start]] }] = st.code;
    return { from: st.from, to: st.to, label: st.label, line: st.boundary ? "dashed" as const : "solid" as const, ref: { path, start, end, text: st.label } };
  });
  return { boxes: walkthroughLanes(w).map((id) => ({ id, title: id, paint: themedBox() })), arrows };
};
