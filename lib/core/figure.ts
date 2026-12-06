import ELK, { type ElkExtendedEdge, type ElkLabel, type ElkNode } from "elkjs";
import * as Effect from "effect/Effect";
import { plainText } from "./labels.ts";
import { esc } from "./text.ts";

export interface Paint { readonly fill: string; readonly stroke: string; readonly text: string; readonly sub: string; readonly opacity?: number | undefined }
export interface Box<R> {
  readonly id: string;
  readonly title: string;
  readonly sub?: string | undefined;
  readonly tip?: string | undefined;
  readonly paint: Paint;
  readonly children?: ReadonlyArray<Box<R>> | undefined;
  readonly ref?: R | undefined;
  readonly line?: "dashed" | "dotted" | undefined;
  readonly mark?: boolean | undefined;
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
  readonly mark?: boolean | undefined;
}
export interface Graph<R> { readonly boxes: ReadonlyArray<Box<R>>; readonly arrows: ReadonlyArray<Arrow<R>>; readonly direction?: "DOWN" | "UP" | "RIGHT" | "LEFT" | undefined }

interface Size { w: number; h: number }
export interface Metrics {
  readonly box: (b: Box<unknown>) => Size;
  readonly label: (a: Arrow<unknown>, i: number) => Size & { lines: string[] };
  readonly group: { readonly top: number; readonly pad: number; readonly inset: number; readonly titleWidth: (title: string) => number; readonly titleSlides: boolean };
  readonly spacing: { readonly node: number; readonly layer: number };
}

interface Point { x: number; y: number }
export interface Laid<R> {
  width: number;
  height: number;
  boxes: { box: Box<R>; x: number; y: number; w: number; h: number; titleX?: number }[];
  wires: { points: Point[]; arrow: Arrow<R> | null }[];
  labels: { x: number; y: number; w: number; h: number; text: string; lines: string[]; anchor: "start" | "middle"; arrow: Arrow<R> }[];
}

export const themedBox = (accent = false): Paint => ({ fill: "var(--background)", stroke: accent ? "var(--chart-1)" : "var(--outline)", text: "var(--foreground)", sub: "var(--muted-foreground)" });
export const themedLine = (accent = false) => (accent ? "var(--chart-1)" : "var(--muted-foreground)");

const READABLE_SCALE = 0.85;
interface Font { readonly px: number; readonly line: number; readonly max: number }
const TITLE: Font = { px: 12, line: 16, max: 120 }, SMALL: Font = { px: 11, line: 14, max: 90 }, PAD = 12, GROUP_TOP = 26, CLEAR = 4;
const DASH = { solid: "", dashed: ` stroke-dasharray="5 3"`, dotted: ` stroke-dasharray="1 3"` } as const;

const DEJAVU_SANS_ADVANCES = [32, 41, 46, 84, 64, 96, 78, 28, 40, 40, 50, 84, 32, 37, 32, 34, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 34, 34, 84, 84, 84, 54, 100, 69, 69, 70, 78, 64, 58, 78, 76, 30, 30, 66, 56, 87, 75, 79, 61, 79, 70, 64, 62, 74, 69, 99, 69, 62, 69, 40, 34, 40, 84, 50, 50, 62, 64, 55, 64, 62, 36, 64, 64, 28, 28, 58, 28, 98, 64, 62, 64, 64, 42, 53, 40, 64, 60, 82, 60, 60, 53, 64, 34, 64, 84];
const estimateTextWidth = (text: string, px: number) => ([...text].reduce((w, c) => w + (DEJAVU_SANS_ADVANCES[c.charCodeAt(0) - 32] ?? 100), 0) * px) / 100;

const words = (text: string) => text.split(/\s+/).filter(Boolean).flatMap((w) => w.split(/(?<=[^/]\/)(?=[^/])/).map((part, i) => ({ part, joint: i ? "" : " " })));
const wrap = (text: string, font: Font) => {
  const lines: string[] = [];
  for (const { part, joint } of words(text)) {
    const last = lines.at(-1);
    if (last !== undefined && estimateTextWidth(`${last}${joint}${part}`, font.px) <= font.max) lines[lines.length - 1] = `${last}${joint}${part}`;
    else lines.push(part);
  }
  return lines;
};
const widthOf = (lines: ReadonlyArray<string>, font: Font) => Math.max(0, ...lines.map((l) => estimateTextWidth(l, font.px)));
const text = (b: Box<unknown>) => ({ title: wrap(b.title, TITLE), sub: b.sub ? wrap(b.sub, SMALL) : [] });
const size = (b: Box<unknown>) => {
  const t = text(b);
  return { w: Math.max(widthOf(t.title, TITLE), widthOf(t.sub, SMALL)) + 2 * PAD, h: t.title.length * TITLE.line + t.sub.length * SMALL.line + 2 * PAD };
};

export const pageMetrics: Metrics = {
  box: size,
  label: (a) => {
    const lines = wrap(a.label ?? "", SMALL);
    return { lines, w: widthOf(lines, SMALL), h: lines.length * SMALL.line };
  },
  group: { top: GROUP_TOP, pad: PAD, inset: PAD, titleWidth: (title) => estimateTextWidth(title, SMALL.px), titleSlides: true },
  spacing: { node: 24, layer: 32 },
};

const elk = new ELK.default();

export const layoutGraph = <R>(graph: Graph<R>, metrics: Metrics = pageMetrics) => Effect.gen(function* () {
  const whole = yield* layoutWhole(graph, metrics);
  const parts = connectedParts(graph);
  if (whole.width <= WRAP_WIDTH || parts.length < 2) return whole;
  return shelve(yield* Effect.forEach(parts, (p) => layoutWhole(p, metrics)), metrics.spacing.node);
});

const WRAP_WIDTH = 960;

const layoutWhole = <R>(graph: Graph<R>, metrics: Metrics) => Effect.gen(function* () {
  const first = yield* layoutPass(graph, metrics, new Map());
  return first.short.size ? (yield* layoutPass(graph, metrics, first.short)).out : first.out;
});

const connectedParts = <R>(graph: Graph<R>): Graph<R>[] => {
  const top = new Map<string, number>();
  const mark = (b: Box<R>, i: number) => { top.set(b.id, i); for (const c of b.children ?? []) mark(c, i); };
  graph.boxes.forEach((b, i) => mark(b, i));
  const root = graph.boxes.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  for (const a of graph.arrows) root[find(top.get(a.from)!)] = find(top.get(a.to)!);
  const parts = new Map<number, Graph<R>>();
  graph.boxes.forEach((b, i) => { const p = parts.get(find(i)) ?? { ...graph, boxes: [], arrows: [] }; parts.set(find(i), { ...p, boxes: [...p.boxes, b] }); });
  for (const a of graph.arrows) { const k = find(top.get(a.from)!), p = parts.get(k)!; parts.set(k, { ...p, arrows: [...p.arrows, a] }); }
  return [...parts.values()].sort((x, y) => y.arrows.length - x.arrows.length);
};

const shelve = <R>(parts: ReadonlyArray<Laid<R>>, gap: number): Laid<R> => {
  const width = Math.max(WRAP_WIDTH, ...parts.map((p) => p.width));
  const out: Laid<R> = { width: 0, height: 0, boxes: [], wires: [], labels: [] };
  let x = 0, y = 0, row = 0;
  for (const p of parts) {
    if (x && x + p.width > width) { x = 0; y += row + gap; row = 0; }
    out.boxes.push(...p.boxes.map((b) => ({ ...b, x: b.x + x, y: b.y + y, ...(b.titleX !== undefined && { titleX: b.titleX + x }) })));
    out.wires.push(...p.wires.map((w) => ({ ...w, points: w.points.map((q) => ({ x: q.x + x, y: q.y + y })) })));
    out.labels.push(...p.labels.map((l) => ({ ...l, x: l.x + x, y: l.y + y })));
    out.width = Math.max(out.width, x + p.width); out.height = Math.max(out.height, y + p.height);
    x += p.width + gap; row = Math.max(row, p.height);
  }
  return out;
};

const layoutPass = <R>(graph: Graph<R>, m: Metrics, widen: ReadonlyMap<string, number>) => Effect.gen(function* () {
  const { group } = m;
  const spacing = { "elk.spacing.nodeNode": String(m.spacing.node), "elk.layered.spacing.nodeNodeBetweenLayers": String(m.spacing.layer) };
  const byId = new Map<string, Box<R>>();
  const node = (b: Box<R>): ElkNode => {
    byId.set(b.id, b);
    if (b.children?.length) return { id: b.id, layoutOptions: { ...spacing, "elk.padding": `[top=${group.top},left=${group.pad + (widen.get(b.id) ?? 0)},bottom=${group.pad},right=${group.pad}]` }, children: b.children.map(node) };
    const { w, h } = m.box(b);
    return { id: b.id, width: w, height: h };
  };
  const labels = graph.arrows.map((a, i) => (a.label ? m.label(a, i) : null));
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": graph.direction ?? "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.json.edgeCoords": "ROOT",
      ...spacing,
    },
    children: graph.boxes.map(node),
    edges: graph.arrows.map((a, i): ElkExtendedEdge => ({
      id: String(i),
      sources: [a.from],
      targets: [a.to],
      labels: labels[i] ? [{ text: a.label!, width: labels[i].w, height: labels[i].h, layoutOptions: { "elk.edgeLabels.inline": "true" } }] : [],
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
    for (const l of (e.labels ?? []) as ElkLabel[]) out.labels.push({ x: l.x!, y: l.y!, w: l.width!, h: l.height!, text: arrow.label!, lines: labels[i]!.lines, anchor: "start", arrow });
  }
  const taken = [
    ...out.wires.flatMap(({ points }) => points.slice(1).map((p, k) => ({ x0: Math.min(p.x, points[k].x), x1: Math.max(p.x, points[k].x), y0: Math.min(p.y, points[k].y), y1: Math.max(p.y, points[k].y) }))),
    ...out.labels.map((l) => ({ x0: l.x, x1: l.x + l.w, y0: l.y, y1: l.y + l.h })),
  ];
  const short = new Map<string, number>();
  for (const b of out.boxes) {
    if (!b.box.children?.length) continue;
    const left = b.x + group.inset, end = left + group.titleWidth(b.box.title), right = b.x + b.w - group.inset;
    const crossing = taken.filter((r) => r.y0 < b.y + group.top && r.y1 > b.y && r.x1 > b.x && r.x0 < b.x + b.w);
    const fits = (x: number) => x >= left && x + end - left <= right && crossing.every((r) => r.x1 + CLEAR <= x || r.x0 - CLEAR >= x + end - left);
    b.titleX = [left, ...(group.titleSlides ? crossing.map((r) => r.x1 + CLEAR) : [])].sort((p, q) => p - q).find(fits);
    if (b.titleX === undefined) short.set(b.box.id, Math.max(end - right, end + CLEAR - Math.min(...crossing.filter((r) => r.x1 + CLEAR > left).map((r) => r.x0))));
  }
  return { out, short };
});

export const layoutSequence = <R>(graph: Graph<R>): Laid<R> => {
  const GAP = 24, ROW = 22, INSET = 8;
  const lanes = graph.boxes.map((box) => ({ box, ...size(box) }));
  const index = new Map(lanes.map((l, i) => [l.box.id, i]));
  const messages = graph.arrows.map((arrow, i) => {
    const text = `${i + 1}. ${arrow.label ?? ""}`, a = index.get(arrow.from)!, b = index.get(arrow.to)!;
    return { arrow, text, a, b, lo: Math.min(a, b), hi: Math.max(a, b), span: Math.max(SMALL.max, widthOf(words(text).map((w) => w.part), SMALL)) + 2 * INSET };
  });
  const xs: number[] = [];
  lanes.forEach((l, i) => xs.push(i === 0 ? l.w / 2 : Math.max(
    xs[i - 1] + (lanes[i - 1].w + l.w) / 2 + GAP,
    ...messages.filter((m) => m.hi === i).map((m) => xs[m.lo] + m.span),
  )));
  const last = lanes.length - 1, h = Math.max(...lanes.map((l) => l.h));
  const out: Laid<R> = { width: Math.ceil(xs[last] + lanes[last].w / 2), height: 0, boxes: lanes.map((l, i) => ({ box: l.box, x: xs[i] - l.w / 2, y: 0, w: l.w, h })), wires: [], labels: [] };
  let top = h + 24;
  for (const m of messages) {
    const lines = wrap(m.text, { ...SMALL, max: xs[m.hi] - xs[m.lo] - 2 * INSET });
    const y = top + 4 + lines.length * SMALL.line, a = xs[m.a], b = xs[m.b], mid = (a + b) / 2, half = widthOf(lines, SMALL) / 2;
    out.wires.push({ points: [{ x: a, y }, { x: b + (b > a ? -2 : 2), y }], arrow: m.arrow });
    out.labels.push({ x: mid - half, y: y - 1 - lines.length * SMALL.line, w: 2 * half, h: lines.length * SMALL.line, text: m.text, lines, anchor: "middle", arrow: m.arrow });
    top += ROW + lines.length * SMALL.line;
  }
  out.height = top + 4;
  for (const x of xs) out.wires.push({ points: [{ x, y: h }, { x, y: top }], arrow: null });
  return out;
};

const px = (n: number) => Math.round(n * 10) / 10;
const tspans = (lines: ReadonlyArray<string>, x: number, y: number, { line }: Font) =>
  lines.map((l, i) => `<tspan x="${px(x)}" y="${px(y + i * line)}">${esc(l)}</tspan>`).join("");

export const drawFigure = <R>(id: string, title: string, laid: Laid<R>, cite: (ref: R) => string) => {
  const colorOf = (a: Arrow<R>) => a.color ?? themedLine();
  const colors = [...new Set(laid.wires.flatMap((w) => (w.arrow ? [colorOf(w.arrow)] : [])))];
  const marker = (color: string) => `dg-${id.replace(/[^\w-]/g, "_")}-${colors.indexOf(color)}`;
  const cited = (ref: R | undefined, label: string, at: string, inner: string) =>
    ref === undefined ? `<g${at}>${inner}</g>` : `<g class="cite dg-cite" tabindex="0" role="button" aria-label="${esc(label)}" data-k="${esc(cite(ref))}"${at}>${inner}</g>`;
  const mark = (x: { mark?: boolean | undefined }) => (x.mark ? ` data-mark=""` : "");
  const node = (b: Box<R>) => ` data-node="${esc(b.id)}"${mark(b)}`, ends = (a: Arrow<R>) => ` data-from="${esc(a.from)}" data-to="${esc(a.to)}"${mark(a)}`;
  const groups: string[] = [], titles: string[] = [], boxes: string[] = [];
  for (const { box: b, x, y, w, h, titleX = x + PAD } of laid.boxes) {
    const rect = `<rect x="${px(x)}" y="${px(y)}" width="${px(w)}" height="${px(h)}" rx="6" fill="${b.paint.fill}"${b.paint.opacity === undefined ? "" : ` fill-opacity="${b.paint.opacity}"`} stroke="${b.paint.stroke}"`;
    if (b.children?.length) {
      groups.push(`${rect} stroke-dasharray="4 3"/>`);
      titles.push(`<text class="dg-group" x="${px(titleX)}" y="${px(y + 17)}" fill="${b.paint.text}">${esc(b.title)}</text>`);
      continue;
    }
    const t = text(b);
    boxes.push(cited(b.ref, b.sub ? `${b.title} · ${b.sub}` : b.title, node(b),
      `${b.tip ? `<title>${esc(b.tip)}</title>` : ""}${rect}${b.line ? DASH[b.line] : ""}/><text class="dg-name" fill="${b.paint.text}">${tspans(t.title, x + PAD, y + PAD + TITLE.px, TITLE)}</text>${t.sub.length ? `<text class="dg-sub" fill="${b.paint.sub}">${tspans(t.sub, x + PAD, y + PAD + t.title.length * TITLE.line + SMALL.px, SMALL)}</text>` : ""}`));
  }
  const wires = laid.wires.map(({ points, arrow: a }) => {
    const d = `M${points.map((p) => `${px(p.x)},${px(p.y)}`).join("L")}`;
    if (!a) return `<path d="${d}" class="dg-life"/>`;
    const m = `url(#${marker(colorOf(a))})`;
    return `<path d="${d}" class="dg-edge"${ends(a)} stroke="${colorOf(a)}"${DASH[a.line]}${a.tail ? ` marker-start="${m}"` : ""}${a.head ?? true ? ` marker-end="${m}"` : ""}/>`;
  });
  const labels = laid.labels.map((l) => cited(l.arrow.ref, l.text, ends(l.arrow), `<rect class="dg-label-bg" x="${px(l.x)}" y="${px(l.y)}" width="${px(l.w)}" height="${px(l.h)}"/><text class="dg-label" text-anchor="${l.anchor}">${tspans(l.lines, l.anchor === "middle" ? l.x + l.w / 2 : l.x, l.y + SMALL.px - 1, SMALL)}</text>`));
  const defs = colors.map((c) => `<marker id="${marker(c)}" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0,0L6,3L0,6z" fill="${c}"/></marker>`);
  return `<svg class="dg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${laid.width} ${laid.height}" width="${laid.width}" style="min-width:${Math.ceil(laid.width * READABLE_SCALE)}px" role="group" aria-label="${esc(plainText(title))}"><defs>${defs.join("")}</defs>${groups.join("")}${wires.join("")}${titles.join("")}${boxes.join("")}${labels.join("")}</svg>`;
};
export interface CodeRef { path: string; start: number; end: number; text: string }
