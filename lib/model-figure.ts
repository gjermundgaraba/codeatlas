import ELK, { type ElkExtendedEdge, type ElkLabel, type ElkNode } from "elkjs";
import * as Effect from "effect/Effect";
import { LikeC4Styles } from "likec4/core/styles";
import { SMALL_CHAR_PX, TITLE_CHAR_PX } from "./text-width.ts";
import { esc } from "./util.ts";

export interface ModelViewNode { readonly id: string; readonly title: string; readonly technology?: string | null; readonly description?: { readonly txt?: string } | string | null; readonly color: string; readonly style?: { readonly opacity?: number }; readonly children: ReadonlyArray<string>; readonly parent: string | null }
export interface ModelViewEdge { readonly id: string; readonly source: string; readonly target: string; readonly label?: string | null; readonly line?: string }
export interface ModelView { readonly nodes: ReadonlyArray<ModelViewNode>; readonly edges: ReadonlyArray<ModelViewEdge> }

const READABLE_SCALE = 0.85;
const TITLE = { px: 12, char: TITLE_CHAR_PX, line: 16, max: 120 }, SMALL = { px: 11, char: SMALL_CHAR_PX, line: 14, max: 90 }, PAD = 12, GROUP_TOP = 26;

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
const tspans = (lines: ReadonlyArray<string>, x: number, y: number, { line }: typeof TITLE) =>
  lines.map((l, i) => `<tspan x="${x}" y="${y + i * line}">${esc(l)}</tspan>`).join("");

const elk = new ELK.default();

export const drawModelView = (view: ModelView, styles: LikeC4Styles) => Effect.gen(function* () {
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  const text = new Map(view.nodes.map((n) => [n.id, { title: wrap(n.title, TITLE), tech: n.technology ? wrap(n.technology, SMALL) : [] }]));
  const elkNode = (n: ModelViewNode): ElkNode => {
    const t = text.get(n.id)!;
    if (n.children.length) return { id: n.id, layoutOptions: { "elk.padding": `[top=${GROUP_TOP},left=${PAD},bottom=${PAD},right=${PAD}]` }, children: n.children.map((c) => elkNode(byId.get(c)!)) };
    return { id: n.id, width: Math.max(widthOf(t.title, TITLE), widthOf(t.tech, SMALL)) + 2 * PAD, height: t.title.length * TITLE.line + t.tech.length * SMALL.line + 2 * PAD };
  };
  const labels = new Map(view.edges.map((e) => [e.id, e.label ? wrap(e.label, SMALL) : []]));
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
    children: view.nodes.filter((n) => !n.parent || !byId.has(n.parent)).map(elkNode),
    edges: view.edges.map((e): ElkExtendedEdge => {
      const lines = labels.get(e.id)!;
      return { id: e.id, sources: [e.source], targets: [e.target], labels: lines.length ? [{ text: e.label!, width: widthOf(lines, SMALL) + 4, height: lines.length * SMALL.line }] : [] };
    }),
  };
  const laid = yield* Effect.promise(() => elk.layout(graph));

  const groups: string[] = [], boxes: string[] = [], paths: string[] = [], edgeLabels: string[] = [];
  const draw = (n: ElkNode, depth: number, ox: number, oy: number) => {
    const m = byId.get(n.id)!, t = text.get(n.id)!, x = ox + n.x!, y = oy + n.y!, w = n.width!, h = n.height!;
    const { elements } = styles.colors(m.color);
    if (n.children?.length) {
      const c = styles.colorsForCompounds(elements)[depth]!;
      groups.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${c.fill}" fill-opacity="${(m.style?.opacity ?? 15) / 100}" stroke="${c.stroke}" stroke-dasharray="4 3"/><text class="mv-group" x="${x + PAD}" y="${y + 17}" fill="${c.stroke}">${esc(m.title)}</text></g>`);
      for (const c of n.children) draw(c, depth + 1, x, y);
      return;
    }
    const description = typeof m.description === "string" ? m.description : m.description?.txt;
    boxes.push(`<g>${description ? `<title>${esc(description)}</title>` : ""}<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${elements.fill}" stroke="${elements.stroke}"/><text class="mv-title" fill="${elements.hiContrast}">${tspans(t.title, x + PAD, y + PAD + TITLE.px, TITLE)}</text>${t.tech.length ? `<text class="mv-small" fill="${elements.loContrast}">${tspans(t.tech, x + PAD, y + PAD + t.title.length * TITLE.line + SMALL.px, SMALL)}</text>` : ""}</g>`);
  };
  for (const n of laid.children ?? []) draw(n, 0, 0, 0);
  for (const e of (laid.edges ?? []) as ElkExtendedEdge[]) {
    const m = view.edges.find((v) => v.id === e.id)!;
    for (const s of e.sections ?? []) {
      const points = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      paths.push(`<path d="M${points.map((p) => `${p.x},${p.y}`).join("L")}" class="mv-edge"${m.line === "solid" ? "" : ` stroke-dasharray="${m.line === "dotted" ? "1 3" : "5 3"}"`} marker-end="url(#mv-arrow)"/>`);
    }
    for (const l of (e.labels ?? []) as ElkLabel[]) edgeLabels.push(`<text class="mv-label">${tspans(labels.get(e.id)!, l.x! + 2, l.y! + SMALL.px - 1, SMALL)}</text>`);
  }
  const width = Math.ceil(laid.width!), height = Math.ceil(laid.height!);
  return `<svg class="mv" viewBox="0 0 ${width} ${height}" width="${width}" style="min-width:${Math.ceil(width * READABLE_SCALE)}px" role="img"><defs><marker id="mv-arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0L6,3L0,6z"/></marker></defs>${groups.join("")}${paths.join("")}${boxes.join("")}${edgeLabels.join("")}</svg>`;
});
