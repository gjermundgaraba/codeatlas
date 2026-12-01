import * as Effect from "effect/Effect";
import { LikeC4Styles } from "likec4/core/styles";
import { flattenMarkdownOrString, type LayoutedView } from "likec4/core/types";
import { layoutGraph, type Arrow, type Box, type Graph, type Metrics } from "./figure.ts";
import { plural } from "./util.ts";

interface Edge { source: string; target: string; label: string | null }
interface Size { width: number; height: number }
export interface DrawnView {
  id: string; type: string; title: string; size: Size; nodes: string[]; boxes: string[]; edges: Edge[]; unconnected: string[];
  leftOut: { source: string; target: string; why: string }[];
}

// likec4 1.61's static viewer opens a view fitted into the window inside 70px of top padding and 32px on the other sides, never above zoom 1.
const WINDOW: Size = { width: 1280, height: 800 }, FIT_PADDING = { x: 64, y: 102 };
const openingZoom = ({ width, height }: Size) => Math.min(1, (WINDOW.width - FIT_PADDING.x) / width, (WINDOW.height - FIT_PADDING.y) / height);

export const within = (id: string, root: string) => id === root || id.startsWith(root + ".");
const refId = (x: any): string | null => (x.ref && !x.selector ? x.ref.model ?? x.ref.deployment : null);
const relationPredicates = (rules: any[]): any[] => rules.flatMap((r) => r.groupRules ? relationPredicates(r.groupRules) : (r.include ?? []).map(function unwrap(p: any): any {
  return p.customRelation ? unwrap(p.customRelation.expr) : p.where ? unwrap(p.where.expr) : p;
}).filter((p: any) => p.source && p.target));

export function drawnView(view: any, parsed: any): DrawnView {
  const edges: Edge[] = view.edges.map((e: any) => ({ source: e.source, target: e.target, label: e.label }));
  const leaves = view.nodes.filter((n: any) => !n.children.length);
  const draws = (a: string, b: string) => edges.some((e) => within(e.source, a) && within(e.target, b));
  const leftOut = relationPredicates(parsed.rules).flatMap((p) => {
    const source = refId(p.source), target = refId(p.target);
    if (!source || !target || draws(source, target) || (p.isBidirectional && draws(target, source))) return [];
    const nested = within(source, target) || within(target, source);
    return [{ source, target, why: nested ? "LikeC4 draws no edge between an element and one nested in it" : "nothing in the model joins them, or a later exclude removed the edge" }];
  });
  return {
    id: view.id, type: view._type, title: view.title ?? view.id, size: { width: view.bounds.width, height: view.bounds.height },
    nodes: leaves.map((n: any) => n.id), boxes: view.nodes.filter((n: any) => n.children.length).map((n: any) => n.id), edges,
    unconnected: leaves.filter((n: any) => !n.inEdges.length && !n.outEdges.length).map((n: any) => n.id),
    leftOut,
  };
}

export const drawnViewText = (v: DrawnView) => [
  `${v.id}: ${v.title} (${v.type} view): ${plural(v.nodes.length, "node")}, ${plural(v.edges.length, "edge")}${v.boxes.length ? `, inside ${plural(v.boxes.length, "box", "boxes")}` : ""}`,
  `  laid out ${v.size.width}×${v.size.height}: the viewer opens it whole at zoom ${openingZoom(v.size).toFixed(2)} in a ${WINDOW.width}×${WINDOW.height} window`,
  `  nodes: ${v.nodes.join(", ") || "none"}`,
  ...(v.boxes.length ? [`  boxes: ${v.boxes.join(", ")}`] : []),
  ...v.edges.map((e) => `  edge ${e.source} -> ${e.target}${e.label ? `: ${e.label.replace(/\s+/g, " ")}` : ""}`),
  ...(v.unconnected.length ? [`  drawn with no edge: ${v.unconnected.join(", ")}`] : []),
  ...v.leftOut.map((x) => `  left out: ${x.source} -> ${x.target}: ${x.why}`),
].join("\n");

export const modelStyles = (model: any) => LikeC4Styles.from(model.project?.styles, model.specification?.customColors);

export const modelGraph = (view: LayoutedView, styles: LikeC4Styles): Graph<never> => {
  const byId = new Map<string, LayoutedView["nodes"][number]>(view.nodes.map((n) => [n.id, n]));
  const box = (n: LayoutedView["nodes"][number], depth: number): Box<never> => {
    const { elements } = styles.colors(n.color);
    if (!n.children.length) return { id: n.id, title: n.title, sub: n.technology ?? undefined, tip: flattenMarkdownOrString(n.description) ?? undefined, paint: { fill: elements.fill, stroke: elements.stroke, text: elements.hiContrast, sub: elements.loContrast } };
    const c = styles.colorsForCompounds(elements)[depth]!;
    return { id: n.id, title: n.title, paint: { fill: c.fill, stroke: c.stroke, text: `color-mix(in srgb, ${c.stroke}, var(--foreground))`, sub: c.stroke, opacity: (n.style.opacity ?? styles.defaults.group.opacity) / 100 }, children: n.children.map((id) => box(byId.get(id)!, depth + 1)) };
  };
  return {
    boxes: view.nodes.filter((n) => !n.parent).map((n) => box(n, 0)),
    arrows: view.edges.map((e) => ({ from: e.source, to: e.target, label: e.label ?? undefined, line: e.line, head: e.dir !== "back" && e.head !== "none", tail: e.dir === "back" || e.dir === "both" || (!!e.tail && e.tail !== "none") })),
  };
};

const DIRECTION = { TB: "DOWN", BT: "UP", LR: "RIGHT", RL: "LEFT" } as const;
const VIEWER_GROUP = { top: 40, pad: 32, inset: 13, char: 10, titleSlides: false };

// likec4 1.61 draws a view from `.likec4/<id>.likec4.snap` in place of its Graphviz layout, as long as each box is at least Graphviz's size, and draws edge points as cubic Bézier segments (1 + 3k points).
export const viewerLayout = (view: LayoutedView, styles: LikeC4Styles) => Effect.gen(function* () {
  const graph = { ...modelGraph(view, styles), direction: DIRECTION[view.autoLayout.direction] };
  const nodes = new Map<string, LayoutedView["nodes"][number]>(view.nodes.map((n) => [n.id, n]));
  const labelOf = new Map<Arrow<unknown>, LayoutedView["edges"][number]["labelBBox"]>(graph.arrows.map((a, i) => [a, view.edges[i]!.labelBBox]));
  const metrics: Metrics = {
    box: (b) => ({ w: nodes.get(b.id)!.width, h: nodes.get(b.id)!.height }),
    label: (a) => ({ lines: [a.label!], w: labelOf.get(a)?.width ?? 0, h: labelOf.get(a)?.height ?? 0 }),
    group: VIEWER_GROUP,
    spacing: { node: view.autoLayout.nodeSep ?? 60, layer: view.autoLayout.rankSep ?? 60, label: 12 },
  };
  const laid = yield* layoutGraph(graph, metrics);
  const at = new Map(laid.boxes.map((b) => [b.box.id, b]));
  const wireOf = (a: Arrow<never>) => laid.wires.filter((w) => w.arrow === a).flatMap((w) => w.points);
  const r = Math.round;
  return {
    ...view,
    _layout: "manual",
    bounds: { x: 0, y: 0, width: laid.width, height: laid.height },
    nodes: view.nodes.map((n) => ({ ...n, x: r(at.get(n.id)!.x), y: r(at.get(n.id)!.y), width: r(at.get(n.id)!.w), height: r(at.get(n.id)!.h) })),
    edges: view.edges.map((e, i) => {
      const a = graph.arrows[i]!, points = wireOf(a).map((p) => [r(p.x), r(p.y)] as [number, number]), l = laid.labels.find((x) => x.arrow === a);
      const { controlPoints: _, ...rest } = e;
      return { ...rest, points: [points[0]!, ...points.slice(1).flatMap((p, k) => [points[k]!, p, p])], labelBBox: l ? { x: r(l.x), y: r(l.y), width: r(l.w), height: r(l.h) } : null };
    }),
  } as LayoutedView;
});
