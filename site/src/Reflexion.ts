import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const CLASSES = ["convergence", "divergence", "absence"] as const;
const Arrow = Schema.Struct({ from: Schema.String, to: Schema.String, cls: Schema.Literals(CLASSES), total: Schema.Number, weak: Schema.Boolean, row: Schema.String });
export const ReflexionLevel = Schema.Struct({
  level: Schema.String,
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, title: Schema.String })),
  arrows: Schema.Array(Arrow),
});
export type ReflexionLevel = typeof ReflexionLevel.Type;

const OpenRow = Command.make("OpenRow", { args: { row: Schema.String } }, ({ row }) => Effect.sync(() => {
  const tr = document.getElementById(row);
  if (tr) {
    for (const x of document.querySelectorAll(".rx-table tr.sel")) x.classList.remove("sel");
    tr.classList.add("sel");
    tr.querySelector("details")?.setAttribute("open", "");
    tr.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  return Component.noop;
}));

const ViewMessage = UiSchema.TaggedEnum({
  EnteredNode: { id: Schema.String },
  LeftNode: {},
  ClickedArrow: { row: Schema.String },
});

const group = (id: string) => id.split(".").slice(0, id.startsWith("system.") ? 2 : 1).join(".");

export const ReflexionView = Html.component({
  name: "ReflexionView",
  props: ReflexionLevel,
  model: Schema.Struct({ focus: Schema.NullOr(Schema.String) }),
  message: ViewMessage,
}).make({
  init: () => ({ focus: null }),
  update: {
    EnteredNode: ($, { id }) => $.evolve({ focus: id }),
    LeftNode: ($) => $.evolve({ focus: null }),
    ClickedArrow: ($, { row }) => $.run(OpenRow.make({ row })),
  },
  view: (h, model) => {
    const { level, nodes, arrows } = h.props;
    const many = nodes.length > 12;
    const W = 1000, H = many ? 860 : 460, R = many ? 255 : 120, cx = W / 2, cy = H / 2;
    const sorted = [...nodes].sort((a, b) => (a.id.startsWith("system.") ? 0 : 1) - (b.id.startsWith("system.") ? 0 : 1) || a.id.localeCompare(b.id));
    const groups = [...new Set(sorted.map((n) => group(n.id)))];
    const slots = sorted.length + groups.length;
    const pos = new Map<string, { x: number; y: number; a: number; g: number }>();
    let slot = 0, last: string | null = null;
    for (const n of sorted) {
      if (group(n.id) !== last) { slot++; last = group(n.id); }
      const a = (2 * Math.PI * slot) / slots - Math.PI / 2;
      pos.set(n.id, { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), a, g: groups.indexOf(group(n.id)) });
      slot++;
    }
    const max = Math.max(...arrows.map((a) => a.total), 1);
    const shrink = (x: number, y: number, tx: number, ty: number, d: number) => { const l = Math.hypot(tx - x, ty - y) || 1; return [x + ((tx - x) * d) / l, y + ((ty - y) * d) / l]; };
    const lines = arrows.map((a) => {
      const p = pos.get(a.from)!, q = pos.get(a.to)!;
      const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const qx = mx + (cx - mx) * 0.45 + (-dy / len) * 10, qy = my + (cy - my) * 0.45 + (dx / len) * 10;
      const [sx, sy] = shrink(p.x, p.y, qx, qy, 8), [ex, ey] = shrink(q.x, q.y, qx, qy, 9);
      const on = model.focus !== null && (a.from === model.focus || a.to === model.focus);
      return h.path
        .class(`rx-arrow ${a.cls}${a.weak ? " weak" : ""}${on ? " on" : ""}`)
        .attrs({ d: `M${sx},${sy} Q${qx},${qy} ${ex},${ey}`, "stroke-width": (1 + 3 * Math.sqrt(a.total / max)).toFixed(2), "marker-end": `url(#rx-head-${level}-${a.cls})`, "data-row": a.row, "aria-label": `${a.cls}: ${a.from.replace(/^system\./, "")} → ${a.to.replace(/^system\./, "")}${a.total ? ` (${a.total})` : ""}` })
        .on("click", ViewMessage.ClickedArrow({ row: a.row }));
    });
    const dots = sorted.map((n) => {
      const p = pos.get(n.id)!;
      const right = Math.cos(p.a) >= 0, deg = (p.a * 180) / Math.PI + (right ? 0 : 180);
      return h.g.class("rx-node").attrs({ tabindex: "0", "aria-label": n.title })
        .on("mouseenter", ViewMessage.EnteredNode({ id: n.id })).on("mouseleave", ViewMessage.LeftNode())
        .on("focus", ViewMessage.EnteredNode({ id: n.id })).on("blur", ViewMessage.LeftNode())
        .children(
          h.circle.attrs({ cx: String(p.x), cy: String(p.y), r: "6", style: `fill: var(--series-${(p.g % 10) + 1})` }),
          h.svgText.attrs({ x: String(right ? 12 : -12), y: "4", transform: `translate(${p.x},${p.y}) rotate(${deg})`, "text-anchor": right ? "start" : "end" }).children(n.label),
        );
    });
    return h.svg.class(model.focus ? "focus" : "").attrs({ role: "img", "aria-label": `Reflexion arrows between ${level}s`, viewBox: `0 0 ${W} ${H}` }).children(
      h.defs.children(...CLASSES.map((c) =>
        h.marker.attrs({ id: `rx-head-${level}-${c}`, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "9", markerHeight: "9", markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" })
          .children(h.path.class(`rx-head ${c}`).attr("d", "M0,0 L10,5 L0,10 z")))),
      h.g.children(...lines),
      h.g.children(...dots),
    );
  },
});

const Filter = Schema.Struct({ convergence: Schema.Boolean, divergence: Schema.Boolean, absence: Schema.Boolean, weak: Schema.Boolean, query: Schema.String });
type Filter = typeof Filter.Type;

const FilterArrows = Mount.make("FilterArrows", { args: Filter.fields }, (node: HTMLElement, _args, changes) =>
  Stream.runForEach(changes, (f) => Effect.sync(() => {
    const doc = node.ownerDocument, text = f.query.toLowerCase();
    for (const tr of doc.querySelectorAll<HTMLElement>(".rx-table tbody tr")) {
      const show = f[tr.dataset.class as (typeof CLASSES)[number]] && (f.weak || tr.dataset.weak !== "1") && (tr.textContent ?? "").toLowerCase().includes(text);
      tr.style.display = show ? "" : "none";
      for (const arrow of doc.querySelectorAll<SVGPathElement>(`.rx-arrow[data-row="${CSS.escape(tr.id)}"]`)) arrow.style.display = show ? "" : "none";
    }
  })).pipe(Effect.as(Component.noop)));

const FilterMessage = UiSchema.TaggedEnum({
  ToggledClass: { cls: Schema.Literals(CLASSES), on: Schema.Boolean },
  ToggledWeak: { on: Schema.Boolean },
  TypedFilter: { query: Schema.String },
});

export const ReflexionFilter = Html.component({
  name: "ReflexionFilter",
  model: Filter,
  message: FilterMessage,
}).make({
  init: () => ({ convergence: true, divergence: true, absence: true, weak: true, query: "" }),
  update: {
    ToggledClass: ($, { cls, on }) => $.evolve({ [cls]: on } as Partial<Record<(typeof CLASSES)[number], boolean>>),
    ToggledWeak: ($, { on }) => $.evolve({ weak: on }),
    TypedFilter: ($, { query }) => $.evolve({ query }),
  },
  view: (h, model) =>
    h.div.class("filter rx-controls").onMount(FilterArrows(model)).children(
      ...CLASSES.map((cls) => h.label.children(h.input.attrs({ type: "checkbox" }).checked(model[cls]).on("change", ({ checked }) => FilterMessage.ToggledClass({ cls, on: checked })), ` ${cls}s`)),
      h.label.children(h.input.attrs({ type: "checkbox" }).checked(model.weak).on("change", ({ checked }) => FilterMessage.ToggledWeak({ on: checked })), " weak arrows"),
      h.input.attrs({ type: "search", placeholder: "Filter arrows", "aria-label": "Filter arrows" }).value(model.query).on("input", ({ value }) => FilterMessage.TypedFilter({ query: value })),
    ),
});
