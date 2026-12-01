import ELK, { type ElkExtendedEdge, type ElkLabel, type ElkNode } from "elkjs";
import * as Effect from "effect/Effect";
import { LikeC4Styles } from "likec4/core/styles";
import { flattenMarkdownOrString, type DiagramEdge, type LayoutedView } from "likec4/core/types";
import { SMALL_CHAR_PX, TITLE_CHAR_PX } from "./text-width.ts";
import { esc } from "./util.ts";

type Node = LayoutedView["nodes"][number];

const READABLE_SCALE = 0.85;
const TITLE = { px: 12, char: TITLE_CHAR_PX, line: 16, max: 120 }, SMALL = { px: 11, char: SMALL_CHAR_PX, line: 14, max: 90 }, PAD = 12, GROUP_TOP = 26;
const DASH = { solid: "", dashed: ` stroke-dasharray="5 3"`, dotted: ` stroke-dasharray="1 3"` } as const;

const wrap = (text: string, { char, max }: typeof TITLE) => {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && (last.length + 1 + word.length) * char <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
};
const widthOf = (lines: ReadonlyArray<string>, { char }: typeof TITLE) => Math.max(0, ...lines.map((l) => l.length * char));
const px = (n: number) => Math.round(n * 10) / 10;
const tspans = (lines: ReadonlyArray<string>, x: number, y: number, { line }: typeof TITLE) =>
  lines.map((l, i) => `<tspan x="${px(x)}" y="${px(y + i * line)}">${esc(l)}</tspan>`).join("");
const arrows = ({ dir, head, tail }: DiagramEdge, marker: string) =>
  `${dir === "back" || dir === "both" || (tail && tail !== "none") ? ` marker-start="url(#${marker})"` : ""}${dir !== "back" && head !== "none" ? ` marker-end="url(#${marker})"` : ""}`;

const elk = new ELK.default();

export const drawModelView = (view: LayoutedView, styles: LikeC4Styles) => Effect.gen(function* () {
  const byId = new Map<string, Node>(view.nodes.map((n) => [n.id, n]));
  const edgeById = new Map<string, { edge: DiagramEdge; label: string[] }>(view.edges.map((e) => [e.id, { edge: e, label: e.label ? wrap(e.label, SMALL) : [] }]));
  const text = new Map<string, { title: string[]; tech: string[] }>(view.nodes.map((n) => [n.id, { title: wrap(n.title, TITLE), tech: n.technology ? wrap(n.technology, SMALL) : [] }]));
  const elkNode = (n: Node): ElkNode => {
    const t = text.get(n.id)!;
    if (n.children.length) return { id: n.id, layoutOptions: { "elk.padding": `[top=${GROUP_TOP},left=${PAD},bottom=${PAD},right=${PAD}]` }, children: n.children.map((c) => elkNode(byId.get(c)!)) };
    return { id: n.id, width: Math.max(widthOf(t.title, TITLE), widthOf(t.tech, SMALL)) + 2 * PAD, height: t.title.length * TITLE.line + t.tech.length * SMALL.line + 2 * PAD };
  };
  const graph: ElkNode = {
    id: "view",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.json.edgeCoords": "ROOT",
      "elk.spacing.nodeNode": "24",
      "elk.layered.spacing.nodeNodeBetweenLayers": "32",
      "elk.spacing.edgeLabel": "4",
      "elk.layered.mergeEdges": "true",
    },
    children: view.nodes.filter((n) => !n.parent).map(elkNode),
    edges: [...edgeById.values()].map(({ edge, label }): ElkExtendedEdge => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
      labels: label.length ? [{ text: edge.label!, width: widthOf(label, SMALL) + 4, height: label.length * SMALL.line }] : [],
    })),
  };
  const laid = yield* Effect.promise(() => elk.layout(graph));

  const marker = `mv-arrow-${view.id.replace(/[^\w-]/g, "_")}`;
  const groups: string[] = [], boxes: string[] = [], paths: string[] = [], edgeLabels: string[] = [];
  const draw = (n: ElkNode, depth: number, ox: number, oy: number) => {
    const m = byId.get(n.id)!, t = text.get(n.id)!, x = px(ox + n.x!), y = px(oy + n.y!), w = px(n.width!), h = px(n.height!);
    const { elements } = styles.colors(m.color);
    if (n.children?.length) {
      const c = styles.colorsForCompounds(elements)[depth]!;
      const opacity = m.style.opacity ?? styles.defaults.group.opacity;
      groups.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${c.fill}" fill-opacity="${opacity / 100}" stroke="${c.stroke}" stroke-dasharray="4 3"/><text class="mv-group" x="${x + PAD}" y="${y + 17}" fill="${c.stroke}">${esc(m.title)}</text></g>`);
      for (const c of n.children) draw(c, depth + 1, ox + n.x!, oy + n.y!);
      return;
    }
    const description = flattenMarkdownOrString(m.description);
    boxes.push(`<g>${description ? `<title>${esc(description)}</title>` : ""}<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${elements.fill}" stroke="${elements.stroke}"/><text class="mv-title" fill="${elements.hiContrast}">${tspans(t.title, x + PAD, y + PAD + TITLE.px, TITLE)}</text>${t.tech.length ? `<text class="mv-small" fill="${elements.loContrast}">${tspans(t.tech, x + PAD, y + PAD + t.title.length * TITLE.line + SMALL.px, SMALL)}</text>` : ""}</g>`);
  };
  for (const n of laid.children ?? []) draw(n, 0, 0, 0);
  for (const e of (laid.edges ?? []) as ElkExtendedEdge[]) {
    const { edge, label } = edgeById.get(e.id)!;
    for (const s of e.sections ?? []) {
      const points = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      paths.push(`<path d="M${points.map((p) => `${px(p.x)},${px(p.y)}`).join("L")}" class="mv-edge"${DASH[edge.line]}${arrows(edge, marker)}/>`);
    }
    for (const l of (e.labels ?? []) as ElkLabel[]) edgeLabels.push(`<text class="mv-label">${tspans(label, l.x! + 2, l.y! + SMALL.px - 1, SMALL)}</text>`);
  }
  const width = Math.ceil(laid.width!), height = Math.ceil(laid.height!);
  return `<svg class="mv" viewBox="0 0 ${width} ${height}" width="${width}" style="min-width:${Math.ceil(width * READABLE_SCALE)}px" role="img"><defs><marker id="${marker}" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0,0L6,3L0,6z"/></marker></defs>${groups.join("")}${paths.join("")}${boxes.join("")}${edgeLabels.join("")}</svg>`;
});
