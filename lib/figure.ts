import ELK, { type ElkExtendedEdge, type ElkLabel, type ElkNode } from "elkjs";
import * as Effect from "effect/Effect";
import { esc } from "./util.ts";

export interface Paint { readonly fill: string; readonly stroke: string; readonly text: string; readonly sub: string; readonly opacity?: number | undefined }
export interface Box<R> {
  readonly id: string;
  readonly title: string;
  readonly sub?: string | undefined;
  readonly tip?: string | undefined;
  readonly paint: Paint;
  readonly children?: ReadonlyArray<Box<R>> | undefined;
  readonly ref?: R | undefined;
}
export interface Arrow<R> {
  readonly from: string;
  readonly to: string;
  readonly label?: string | undefined;
  readonly line: "solid" | "dashed" | "dotted";
  readonly color?: string | undefined;
  readonly head?: boolean | undefined;
  readonly tail?: boolean | undefined;
  readonly ref?: R | undefined;
}
export interface Graph<R> { readonly boxes: ReadonlyArray<Box<R>>; readonly arrows: ReadonlyArray<Arrow<R>> }

interface Point { x: number; y: number }
export interface Laid<R> {
  width: number;
  height: number;
  boxes: { box: Box<R>; x: number; y: number; w: number; h: number; title?: { x: number; lines: string[] } }[];
  wires: { points: Point[]; arrow: Arrow<R> | null }[];
  labels: { x: number; y: number; lines: string[]; anchor: "start" | "middle"; arrow: Arrow<R> }[];
}

export const themedBox = (accent = false): Paint => ({ fill: "var(--background)", stroke: accent ? "var(--chart-1)" : "var(--outline)", text: "var(--foreground)", sub: "var(--muted-foreground)" });
export const themedLine = (accent = false) => (accent ? "var(--chart-1)" : "var(--muted-foreground)");

const READABLE_SCALE = 0.85;
const TITLE = { px: 12, char: 7, line: 16, max: 120 }, SMALL = { px: 11, char: 6.2, line: 14, max: 90 }, GROUP = { ...SMALL, char: 7 }, PAD = 12, CLEAR = 4;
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
const text = (b: Box<unknown>) => ({ title: wrap(b.title, TITLE), sub: b.sub ? wrap(b.sub, SMALL) : [] });
const size = (b: Box<unknown>) => {
  const t = text(b);
  return { w: Math.max(widthOf(t.title, TITLE), widthOf(t.sub, SMALL)) + 2 * PAD, h: t.title.length * TITLE.line + t.sub.length * SMALL.line + 2 * PAD };
};

const elk = new ELK.default();

export const layoutGraph = <R>(graph: Graph<R>) => Effect.gen(function* () {
  const first = yield* layoutPass(graph, new Map());
  return first.short.size ? (yield* layoutPass(graph, first.short)).out : first.out;
});

const layoutPass = <R>(graph: Graph<R>, widen: ReadonlyMap<string, number>) => Effect.gen(function* () {
  const byId = new Map<string, Box<R>>(), titles = new Map<string, string[]>(), minWidth = new Map<string, number>();
  const node = (b: Box<R>): ElkNode => {
    byId.set(b.id, b);
    if (b.children?.length) {
      const children = b.children.map(node);
      const inner = Math.max(...children.map((c) => minWidth.get(c.id)!));
      const title = wrap(b.title, { ...GROUP, max: inner });
      titles.set(b.id, title);
      minWidth.set(b.id, inner + 2 * PAD);
      return { id: b.id, layoutOptions: { "elk.padding": `[top=${title.length * SMALL.line + PAD},left=${PAD + (widen.get(b.id) ?? 0)},bottom=${PAD},right=${PAD}]` }, children };
    }
    const { w, h } = size(b);
    minWidth.set(b.id, w);
    return { id: b.id, width: w, height: h };
  };
  const labels = graph.arrows.map((a) => (a.label ? wrap(a.label, SMALL) : []));
  const root: ElkNode = {
    id: "root",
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
    children: graph.boxes.map(node),
    edges: graph.arrows.map((a, i): ElkExtendedEdge => ({
      id: String(i),
      sources: [a.from],
      targets: [a.to],
      labels: labels[i].length ? [{ text: a.label!, width: widthOf(labels[i], SMALL) + 4, height: labels[i].length * SMALL.line }] : [],
    })),
  };
  const laid = yield* Effect.promise(() => elk.layout(root));
  const out: Laid<R> = { width: Math.ceil(laid.width!), height: Math.ceil(laid.height!), boxes: [], wires: [], labels: [] };
  const place = (n: ElkNode, ox: number, oy: number) => {
    out.boxes.push({ box: byId.get(n.id)!, x: ox + n.x!, y: oy + n.y!, w: n.width!, h: n.height! });
    for (const c of n.children ?? []) place(c, ox + n.x!, oy + n.y!);
  };
  for (const n of laid.children ?? []) place(n, 0, 0);
  for (const e of (laid.edges ?? []) as ElkExtendedEdge[]) {
    const i = +e.id, arrow = graph.arrows[i];
    for (const s of e.sections ?? []) out.wires.push({ points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint], arrow });
    for (const l of (e.labels ?? []) as ElkLabel[]) out.labels.push({ x: l.x! + 2, y: l.y! + SMALL.px - 1, lines: labels[i], anchor: "start", arrow });
  }
  const taken = [
    ...out.wires.flatMap(({ points }) => points.slice(1).map((p, k) => ({ x0: Math.min(p.x, points[k].x), x1: Math.max(p.x, points[k].x), y0: Math.min(p.y, points[k].y), y1: Math.max(p.y, points[k].y) }))),
    ...out.labels.map((l) => ({ x0: l.x, x1: l.x + widthOf(l.lines, SMALL), y0: l.y - SMALL.px, y1: l.y - SMALL.px + l.lines.length * SMALL.line })),
  ];
  const short = new Map<string, number>();
  for (const b of out.boxes) {
    const lines = titles.get(b.box.id);
    if (!lines) continue;
    const w = widthOf(lines, GROUP), bottom = b.y + lines.length * SMALL.line + PAD, right = b.x + b.w - PAD;
    const crossing = taken.filter((r) => r.y0 < bottom && r.y1 > b.y && r.x1 > b.x && r.x0 < b.x + b.w);
    const free = (x: number) => crossing.every((r) => r.x1 + CLEAR <= x || r.x0 - CLEAR >= x + w);
    const x = [b.x + PAD, ...crossing.map((r) => r.x1 + CLEAR)].sort((p, q) => p - q).find((x) => x >= b.x + PAD && free(x) && x + w <= right);
    if (x === undefined) short.set(b.box.id, (widen.get(b.box.id) ?? 0) + b.x + PAD + w + CLEAR - Math.min(...crossing.filter((r) => r.x1 + CLEAR > b.x + PAD).map((r) => r.x0)));
    b.title = { x: x ?? b.x + PAD, lines };
  }
  return { out, short };
});

export const layoutSequence = <R>(graph: Graph<R>): Laid<R> => {
  const GAP = 24, SELF = 30, ROW = 36;
  const lanes = graph.boxes.map((box) => ({ box, ...size(box) }));
  const index = new Map(lanes.map((l, i) => [l.box.id, i]));
  const messages = graph.arrows.map((arrow, i) => {
    const label = `${i + 1}. ${arrow.label ?? ""}`;
    return { arrow, label, a: index.get(arrow.from)!, b: index.get(arrow.to)!, w: label.length * SMALL.char };
  });
  const selfAt = (j: number) => messages.filter((m) => m.a === j && m.b === j);
  const xs: number[] = [];
  lanes.forEach((l, i) => xs.push(i === 0 ? l.w / 2 : Math.max(
    xs[i - 1] + (lanes[i - 1].w + l.w) / 2 + GAP,
    ...messages.filter((m) => m.a !== m.b && Math.max(m.a, m.b) === i).map((m) => xs[Math.min(m.a, m.b)] + m.w + 16),
    ...selfAt(i - 1).map((m) => xs[i - 1] + SELF + m.w + 8),
  )));
  const last = lanes.length - 1, h = Math.max(...lanes.map((l) => l.h)), top = h + 24, bottom = top + messages.length * ROW;
  const out: Laid<R> = {
    width: Math.ceil(Math.max(xs[last] + lanes[last].w / 2, ...selfAt(last).map((m) => xs[last] + SELF + m.w))),
    height: bottom + 4,
    boxes: lanes.map((l, i) => ({ box: l.box, x: xs[i] - l.w / 2, y: 0, w: l.w, h })),
    wires: xs.map((x) => ({ points: [{ x, y: h }, { x, y: bottom }], arrow: null })),
    labels: [],
  };
  messages.forEach((m, i) => {
    const y = top + i * ROW + ROW / 2, a = xs[m.a], b = xs[m.b];
    if (m.a === m.b) {
      out.wires.push({ points: [{ x: a, y: y - 6 }, { x: a + 24, y: y - 6 }, { x: a + 24, y: y + 6 }, { x: a + 2, y: y + 6 }], arrow: m.arrow });
      out.labels.push({ x: a + SELF, y: y - 5, lines: [m.label], anchor: "start", arrow: m.arrow });
    } else {
      out.wires.push({ points: [{ x: a, y }, { x: b + (b > a ? -2 : 2), y }], arrow: m.arrow });
      out.labels.push({ x: (a + b) / 2, y: y - 5, lines: [m.label], anchor: "middle", arrow: m.arrow });
    }
  });
  return out;
};

const px = (n: number) => Math.round(n * 10) / 10;
const tspans = (lines: ReadonlyArray<string>, x: number, y: number, { line }: typeof TITLE) =>
  lines.map((l, i) => `<tspan x="${px(x)}" y="${px(y + i * line)}">${esc(l)}</tspan>`).join("");

export const layout = <R>(kind: "flow" | "sequence", graph: Graph<R>) => (kind === "sequence" ? Effect.succeed(layoutSequence(graph)) : layoutGraph(graph));

export const drawFigure = <R>(id: string, title: string, laid: Laid<R>, cite: (ref: R) => string) => {
  const colorOf = (a: Arrow<R>) => a.color ?? themedLine();
  const colors = [...new Set(laid.wires.flatMap((w) => (w.arrow ? [colorOf(w.arrow)] : [])))];
  const marker = (color: string) => `dg-${id.replace(/[^\w-]/g, "_")}-${colors.indexOf(color)}`;
  const cited = (ref: R | undefined, label: string, inner: string) =>
    ref === undefined ? `<g>${inner}</g>` : `<g class="cite dg-cite" tabindex="0" role="button" aria-label="${esc(label)}" data-k="${esc(cite(ref))}">${inner}</g>`;
  const groups: string[] = [], titles: string[] = [], boxes: string[] = [];
  for (const { box: b, x, y, w, h, title } of laid.boxes) {
    const rect = `<rect x="${px(x)}" y="${px(y)}" width="${px(w)}" height="${px(h)}" rx="6" fill="${b.paint.fill}"${b.paint.opacity === undefined ? "" : ` fill-opacity="${b.paint.opacity}"`} stroke="${b.paint.stroke}"`;
    if (b.children?.length) {
      groups.push(`${rect} stroke-dasharray="4 3"/>`);
      if (title) titles.push(`<text class="dg-group" fill="${b.paint.text}">${tspans(title.lines, title.x, y + PAD / 2 + SMALL.px, SMALL)}</text>`);
      continue;
    }
    const t = text(b);
    boxes.push(cited(b.ref, b.sub ? `${b.title} · ${b.sub}` : b.title,
      `${b.tip ? `<title>${esc(b.tip)}</title>` : ""}${rect}/><text class="dg-name" fill="${b.paint.text}">${tspans(t.title, x + PAD, y + PAD + TITLE.px, TITLE)}</text>${t.sub.length ? `<text class="dg-sub" fill="${b.paint.sub}">${tspans(t.sub, x + PAD, y + PAD + t.title.length * TITLE.line + SMALL.px, SMALL)}</text>` : ""}`));
  }
  const wires = laid.wires.map(({ points, arrow: a }) => {
    const d = `M${points.map((p) => `${px(p.x)},${px(p.y)}`).join("L")}`;
    if (!a) return `<path d="${d}" class="dg-life"/>`;
    const m = `url(#${marker(colorOf(a))})`;
    return `<path d="${d}" class="dg-edge" stroke="${colorOf(a)}"${DASH[a.line]}${a.tail ? ` marker-start="${m}"` : ""}${a.head ?? true ? ` marker-end="${m}"` : ""}/>`;
  });
  const labels = laid.labels.map((l) => cited(l.arrow.ref, l.lines.join(" "), `<text class="dg-label" text-anchor="${l.anchor}">${tspans(l.lines, l.x, l.y, SMALL)}</text>`));
  const defs = colors.map((c) => `<marker id="${marker(c)}" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0,0L6,3L0,6z" fill="${c}"/></marker>`);
  return `<svg class="dg" viewBox="0 0 ${laid.width} ${laid.height}" width="${laid.width}" style="min-width:${Math.ceil(laid.width * READABLE_SCALE)}px" role="group" aria-label="${esc(title)}"><defs>${defs.join("")}</defs>${groups.join("")}${wires.join("")}${titles.join("")}${boxes.join("")}${labels.join("")}</svg>`;
};
