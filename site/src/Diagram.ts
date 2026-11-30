import { Mount, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const DiagramNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: Schema.optional(Schema.String),
  highlight: Schema.optional(Schema.Boolean),
  k: Schema.optional(Schema.String),
});
const DiagramEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  label: Schema.optional(Schema.String),
  highlight: Schema.optional(Schema.Boolean),
  dashed: Schema.optional(Schema.Boolean),
  k: Schema.optional(Schema.String),
});
export const DiagramSpec = Schema.Struct({
  title: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["flow", "sequence"])),
  nodes: Schema.Array(DiagramNode),
  edges: Schema.Array(DiagramEdge),
});
export type DiagramSpec = typeof DiagramSpec.Type;
type DiagramNode = typeof DiagramNode.Type;
type Drawn<M> = { readonly svg: ReadonlyArray<View.Input<M>>; readonly width: number; readonly height: number };

const MeasureWidth = Mount.makeStream("MeasureWidth", {}, (svg: SVGSVGElement) =>
  Stream.callback<number>(Effect.fnUntraced(function* (queue) {
    const node = svg.parentElement!;
    const send = () => { const w = node.getBoundingClientRect().width; if (w) Queue.offerUnsafe(queue, w); };
    const ro = yield* Effect.acquireRelease(Effect.sync(() => new ResizeObserver(send)), (ro) => Effect.sync(() => ro.disconnect()));
    ro.observe(node);
    send();
  })));

const Message = UiSchema.TaggedEnum({ MeasuredWidth: { width: Schema.Number } });

export const Diagram = Html.component({
  name: "Diagram",
  props: DiagramSpec,
  model: Schema.Struct({ width: Schema.Number }),
  message: Message,
}).make({
  init: () => ({ width: 0 }),
  update: { MeasuredWidth: ($, { width }) => $.evolve({ width }) },
  view: (h, model) => {
    const d = h.props;
    const drawn = model.width ? (d.kind === "sequence" ? sequence(h, d, model.width) : flow(h, d, model.width)) : undefined;
    return h.svg
      .attrs({
        width: drawn ? String(drawn.width) : "100%",
        role: "img",
        "aria-label": d.title ?? "",
        ...(drawn ? { viewBox: `0 0 ${drawn.width} ${drawn.height}` } : {}),
      })
      .onMount(MeasureWidth().pipe(Mount.map((width) => Message.MeasuredWidth({ width }))))
      .children(...(drawn?.svg ?? []));
  },
});

const cite = <M>(h: Html.H<M>, k: string | undefined, label: string, ...inner: ReadonlyArray<View.Input<M>>) =>
  k ? h.g.class("cite dg-cite").attrs({ tabindex: "0", role: "button", "aria-label": label, "data-k": k }).children(...inner) : h.g.children(...inner);

const markers = <M>(h: Html.H<M>) =>
  h.defs.children(...([["dg-a", "var(--muted-foreground)"], ["dg-h", "var(--chart-1)"]] as const).map(([id, fill]) =>
    h.marker.attrs({ id, viewBox: "0 0 6 6", refX: "5", refY: "3", markerWidth: "6", markerHeight: "6", markerUnits: "userSpaceOnUse", orient: "auto" })
      .children(h.path.attrs({ d: "M0,0L6,3L0,6z", fill })),
  ));

const NAME_PX = 7, SMALL_PX = 6.2;
const textWidth = (s: string, px: number) => s.length * px;

const fit = (t: string | undefined, w: number, px: number) => {
  const s = t ?? "", n = Math.floor((w - 20) / px);
  return s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s;
};

const box = <M>(h: Html.H<M>, x: number, y: number, w: number, hh: number, n: DiagramNode) =>
  cite(h, n.k, n.sub ? `${n.label} · ${n.sub}` : n.label,
    h.rect.attrs({ x: String(x + 0.5), y: String(y + 0.5), width: String(w - 1), height: String(hh - 1), rx: "6", fill: "var(--background)", stroke: n.highlight ? "var(--chart-1)" : "var(--border)", "stroke-width": n.highlight ? "1.5" : "1" }),
    h.svgText.class("dg-n").attrs({ x: String(x + 10), y: String(y + (n.sub ? 18 : 25)) }).children(fit(n.label, w, NAME_PX)),
    n.sub ? h.svgText.class("dg-s").attrs({ x: String(x + 10), y: String(y + 34) }).children(fit(n.sub, w, SMALL_PX)) : "",
  );

const arrow = <M>(h: Html.H<M>, d: string, e: { highlight?: boolean | undefined; dashed?: boolean | undefined }) =>
  h.path.attrs({
    d,
    fill: "none",
    stroke: e.highlight ? "var(--chart-1)" : "var(--muted-foreground)",
    "stroke-width": e.highlight ? "1.5" : "1",
    ...(e.dashed ? { "stroke-dasharray": "3 3" } : {}),
    "marker-end": `url(#dg-${e.highlight ? "h" : "a"})`,
  });

const layers = (d: DiagramSpec) => {
  const ids = d.nodes.map((n) => n.id);
  const layer = new Map(ids.map((id) => [id, 0]));
  for (let i = 0; i < ids.length; i++) {
    for (const e of d.edges) {
      const from = layer.get(e.from)!, to = layer.get(e.to)!;
      if (e.from !== e.to && to <= from && from < ids.length - 1) layer.set(e.to, from + 1);
    }
  }
  const cols: DiagramNode[][] = [];
  for (const n of d.nodes) (cols[layer.get(n.id)!] ??= []).push(n);
  return cols.filter(Boolean);
};

function flow<M>(h: Html.H<M>, d: DiagramSpec, w: number): Drawn<M> {
  const cols = layers(d), NH = 44, gapY = 28, GAP = 100;
  const wide = w >= 120 * cols.length + GAP * (cols.length - 1);
  const pos = new Map<string, { col: number; x: number; y: number; w: number }>();
  let height: number;
  if (wide) {
    const NW = Math.min(170, (w - GAP * (cols.length - 1)) / cols.length), step = cols.length > 1 ? (w - NW) / (cols.length - 1) : 0;
    const rows = Math.max(...cols.map((c) => c.length));
    cols.forEach((c, i) => c.forEach((n, j) => pos.set(n.id, { col: i, x: i * step, y: j * (NH + gapY) + ((rows - c.length) * (NH + gapY)) / 2, w: NW })));
    height = rows * (NH + gapY) - gapY;
  } else {
    let y = 0;
    cols.forEach((c, i) => { const NW = (w - 12 * (c.length - 1)) / c.length; c.forEach((n, j) => pos.set(n.id, { col: i, x: j * (NW + 12), y, w: NW })); y += NH + 48; });
    height = y - 48;
  }
  const paths: View.Input<M>[] = [], labels: View.Input<M>[] = [];
  let belowBoxLanes = 0;
  for (const e of d.edges) {
    const a = pos.get(e.from)!, b = pos.get(e.to)!;
    let path: string, lx: number, ly: number;
    if (wide) {
      const ay = a.y + NH / 2, by = b.y + NH / 2, ax = a.x + a.w, bx = b.x - 2;
      if (b.col !== a.col + 1) {
        const lane = belowBoxLanes++, belowBoxes = height + 16 + 14 * lane, g1 = ax + 12 + 6 * lane, g2 = b.x - 12 - 6 * lane;
        path = `M${ax},${ay}H${g1}V${belowBoxes}H${g2}V${by}H${bx}`; lx = (g1 + g2) / 2; ly = belowBoxes - 4;
      } else if (b.x > a.x) {
        const mx = (ax + bx) / 2;
        path = `M${ax},${ay}H${mx}V${by}H${bx}`; lx = mx; ly = Math.min(ay, by) - 6;
      } else {
        const yy = Math.max(a.y, b.y) + NH + 14;
        path = `M${a.x + a.w / 2},${a.y + NH}V${yy}H${b.x + b.w / 2}V${b.y + NH + 2}`; lx = (a.x + b.x + b.w) / 2; ly = yy - 4;
      }
    } else {
      const ax = a.x + a.w / 2, bx = b.x + b.w / 2;
      if (b.y > a.y) { const my = (a.y + NH + b.y) / 2; path = `M${ax},${a.y + NH}V${my}H${bx}V${b.y - 2}`; lx = Math.max(ax, bx) + 6; ly = my - 4; }
      else { path = `M${a.x + a.w},${a.y + NH / 2}H${w - 2}V${b.y + NH / 2}H${b.x + b.w + 2}`; lx = w - 4; ly = (a.y + b.y) / 2 + NH / 2; }
    }
    paths.push(arrow(h, path, e));
    if (e.label) {
      const anchor = wide ? "middle" : b.y <= a.y ? "end" : "start";
      labels.push(cite(h, e.k, e.label, h.svgText.class("dg-e").attrs({ x: String(lx), y: String(ly), "text-anchor": anchor }).children(e.label)));
    }
  }
  const boxes = d.nodes.map((n) => { const p = pos.get(n.id)!; return box(h, p.x, p.y, p.w, NH, n); });
  return { svg: [markers(h), ...paths, ...boxes, ...labels], width: w, height: height + (wide ? 24 + 14 * belowBoxLanes : 4) };
}

function sequence<M>(h: Html.H<M>, d: DiagramSpec, avail: number): Drawn<M> {
  const NH = 44, row = 36, top = NH + 24;
  const natural = d.nodes.map((n) => textWidth(n.label, NAME_PX) + 28);
  const label = (e: DiagramSpec["edges"][number], i: number) => `${i + 1}. ${e.label ?? ""}`;
  const index = new Map(d.nodes.map((n, i) => [n.id, i]));
  const before = natural.map((_, i) => natural.slice(0, i).reduce((a, b) => a + b, 0) + natural[i] / 2);
  const selfLabels = d.edges.flatMap((e, i) => e.from === e.to ? [{ j: index.get(e.from)!, end: 30 + textWidth(label(e, i), SMALL_PX) }] : []);
  const total = natural.reduce((a, b) => a + b, 0);
  const spare = Math.max(0, Math.min((avail - total) / d.nodes.length, ...selfLabels.map(({ j, end }) => (avail - before[j] - end) / (j + 0.5))));
  const lane = new Map(d.nodes.map((n, i) => [n.id, { x: before[i] + spare * (i + 0.5), w: natural[i] - 8 }]));
  const width = Math.max(total + spare * d.nodes.length, ...selfLabels.map(({ j, end }) => before[j] + spare * (j + 0.5) + end));
  const lanes = d.nodes.flatMap((n) => {
    const { x, w: nw } = lane.get(n.id)!;
    return [box(h, x - nw / 2, 0, nw, NH, n), h.line.attrs({ x1: String(x), x2: String(x), y1: String(NH), y2: String(top + d.edges.length * row), stroke: "var(--border)" })];
  });
  const messages = d.edges.flatMap((e, i) => {
    const y = top + i * row + row / 2, a = lane.get(e.from)!.x, b = lane.get(e.to)!.x;
    const self = a === b;
    const line = self ? arrow(h, `M${a},${y - 6}h24v12h-22`, { highlight: e.highlight }) : arrow(h, `M${a},${y}H${b + (b > a ? -2 : 2)}`, e);
    const text = label(e, i), half = textWidth(text, SMALL_PX) / 2;
    return [line, cite(h, e.k, text, h.svgText.class("dg-e").attrs({ x: String(self ? a + 30 : Math.min(Math.max((a + b) / 2, half), width - half)), y: String(y - 5), "text-anchor": self ? "start" : "middle" }).children(text))];
  });
  return { svg: [markers(h), ...lanes, ...messages], width, height: top + d.edges.length * row + 4 };
}
