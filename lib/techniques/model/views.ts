import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { LikeC4 } from "likec4";
import { ElementNodeMetrics, elementNodePaddings, LikeC4Styles } from "likec4/core/styles";
import { flattenMarkdownOrString, type LayoutedView } from "likec4/core/types";
import { layoutGraph, type Arrow, type Box, type Graph, type Metrics } from "../../core/figure.ts";
import { listFiles, readJSON, readText, writeJSON, type Atlas, type Io } from "../../core/io.ts";
import { AtlasError, ROOT } from "../../core/config.ts";
import { hash16 } from "../../claims/claims.ts";
import { plural } from "../../core/text.ts";

type Parsed = { model: any; at: Record<string, string>; parsedViews: any[] };
type Cached = { key: string } & (Parsed | { errors: string[] });

export const loadModel = (atlas: Atlas) => Effect.gen(function* () {
  const mdir = atlas.content("model");
  const files = yield* listFiles(mdir);
  if (!files.some((f) => f.endsWith(".c4"))) return null;
  const { version } = yield* readJSON(path.join(ROOT, "node_modules/likec4/package.json"));
  const key = hash16(JSON.stringify([version, ...(yield* Effect.forEach(files, (f) => Effect.map(readText(f), (t) => [path.relative(mdir, f), t])))]));
  const cache = atlas.build("likec4-model.json");
  let c: Cached | null = yield* readJSON(cache, null);
  if (c?.key !== key) {
    c = { key, ...(yield* parseModel(mdir).pipe(Effect.catchTag("ModelInvalid", (e) => Effect.succeed({ errors: [...e.errors] })))) };
    yield* writeJSON(cache, c);
  }
  if ("errors" in c) return yield* new ModelInvalid({ errors: c.errors });
  return { model: c.model, at: c.at, parsedViews: c.parsedViews };
});

const parseModel = (mdir: string) => {
  const lc4 = <A>(what: string, f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => new AtlasError({ message: `likec4 ${what}: ${e instanceof Error ? e.message : e}` }) });
  return Effect.acquireUseRelease(
    lc4("load", () => LikeC4.fromWorkspace(mdir, { printErrors: false, logger: false })),
    (lc) => Effect.gen(function* () {
      const where = (fsPath: string, line: number) => `${path.relative(mdir, fsPath)}:${line + 1}`;
      const errors = lc.getErrors().map((e) => `${where(e.sourceFsPath, e.line)}: ${e.message}`);
      if (errors.length) return yield* new ModelInvalid({ errors });
      const model = (yield* lc4("layout", () => lc.layoutedModel())).$data;
      const parsed = (yield* lc4("parse", () => lc.parsedModel())).$data;
      const at: Record<string, string> = {};
      const ls = lc.languageServices;
      const located = [
        ...Object.values(model.elements).map(({ id }) => [`element ${id}`, ls.locate({ element: id })] as const),
        ...Object.values(model.relations).map(({ id }) => [`relation ${id}`, ls.locate({ relation: id })] as const),
        ...Object.values(model.deployments.relations).map(({ id }) => [`deployment ${id}`, ls.locate({ relation: id })] as const),
        ...Object.values(model.deployments.elements).map(({ id }) => [`deployment ${id}`, ls.locate({ deployment: id })] as const),
        ...Object.values(model.views).map(({ id }) => [`view ${id}`, ls.locate({ view: id })] as const),
      ];
      for (const [key, loc] of located) if (loc) at[key] = where(fileURLToPath(loc.uri), loc.range.start.line);
      return { model: model as any, at, parsedViews: Object.values<any>(parsed.views) } satisfies Parsed;
    }),
    (lc) => Effect.promise(() => lc.dispose()),
  );
};

export const readBuiltModel = (atlas: Atlas): Io<any> => Effect.map(readJSON(atlas.build("likec4-model.json"), null), (c) => c?.model ?? null);

export class ModelInvalid extends Schema.TaggedError<ModelInvalid>()("ModelInvalid", { errors: Schema.Array(Schema.String) }) {}

export const loadValidModel = (atlas: Atlas) => loadModel(atlas).pipe(Effect.catchTag("ModelInvalid", (e) => new AtlasError({ message: `content/model does not validate:\n${e.errors.join("\n")}` })));

interface Edge { source: string; target: string; label: string | null }
interface Size { width: number; height: number }
export interface DrawnView {
  id: string; type: string; title: string; size: Size; nodes: string[]; boxes: string[]; edges: Edge[]; unconnected: string[];
  leftOut: { source: string; target: string; why: string }[];
}

// likec4 1.61's static viewer opens a view fitted into the window inside 70px of top padding and 32px on the other sides, never above zoom 1.
const WINDOW: Size = { width: 1280, height: 800 }, FIT_PADDING = { x: 64, y: 102 };
export const READABLE_ZOOM = 0.75;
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
const VIEWER_GROUP = { top: 40, pad: 20, inset: 13, titleWidth: (title: string) => title.length * 10, titleSlides: false };

// LikeC4 1.61 estimates a character at CHAR_EM of the font size when it fits text into a node.
const CHAR_EM = 0.55;
// LikeC4 1.61 centres node text and draws the node's action buttons over its bottom 30 px; the text stays 6 px above them.
const TEXT_BOTTOM_INSET = 36;

const lineCount = (text: string, perLine: number) => text.split(/\r?\n/).reduce((n, paragraph) => {
  let lines = 0, used = Infinity;
  for (const word of paragraph.split(/\s+/).filter(Boolean)) {
    if (used + 1 + word.length <= perLine) used += 1 + word.length;
    else [lines, used] = [lines + Math.ceil(word.length / perLine), word.length % perLine || perLine];
  }
  return n + Math.max(lines, 1);
}, 0);
const nodeHeight = (n: LayoutedView["nodes"][number], styles: LikeC4Styles) => {
  const { sizes: { size }, values: { padding, textSize } } = styles.nodeSizes(n.style);
  const pad = elementNodePaddings(n.shape, padding);
  const blocks = ([["title", n.title, 1], ["technology", n.technology, ElementNodeMetrics.technology.fontSizeRatio], ["description", flattenMarkdownOrString(n.description), ElementNodeMetrics.description.fontSizeRatio]] as const).flatMap(([kind, text, ratio]) => {
    const { lineHeight, maxLines } = ElementNodeMetrics[kind];
    const perLine = Math.floor((n.width - pad.left - pad.right) / (CHAR_EM * textSize * ratio));
    return text?.trim() && maxLines[size] ? [Math.min(lineCount(text.trim(), perLine), maxLines[size]) * textSize * ratio * lineHeight] : [];
  });
  const gap = n.technology && n.description ? ElementNodeMetrics.contentGapDense : ElementNodeMetrics.contentGap;
  const text = blocks.reduce((h, b) => h + b, 0) + gap * (blocks.length - 1);
  return Math.max(n.height, Math.ceil(text + pad.top - pad.bottom + 2 * TEXT_BOTTOM_INSET));
};

// likec4 1.61 draws a view from `.likec4/<id>.likec4.snap` in place of its Graphviz layout and expects edge points encoded as cubic Bézier segments (1 + 3k points).
// VIEWER_GROUP's top, inset and title width are measured from likec4 1.61's compound title.
export const viewerLayout = (view: LayoutedView, styles: LikeC4Styles) => Effect.gen(function* () {
  const graph = { ...modelGraph(view, styles), direction: DIRECTION[view.autoLayout.direction] };
  const nodes = new Map<string, LayoutedView["nodes"][number]>(view.nodes.map((n) => [n.id, n]));
  const metrics: Metrics = {
    box: (b) => ({ w: nodes.get(b.id)!.width, h: nodeHeight(nodes.get(b.id)!, styles) }),
    label: (a, i) => ({ lines: [a.label!], w: view.edges[i]!.labelBBox!.width, h: view.edges[i]!.labelBBox!.height }),
    group: VIEWER_GROUP,
    spacing: { node: view.autoLayout.nodeSep ?? 40, layer: view.autoLayout.rankSep ?? 40 },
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

export const viewerZoom = (view: LayoutedView, styles: LikeC4Styles) => Effect.map(viewerLayout(view, styles), (laid) => openingZoom(laid.bounds));
