import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { REFLEXION_CLASSES as CLASSES, REFLEXION_CLASS_LABELS, ReflexionLevel } from "../../lib/facts.ts";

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

const MIN_SPOKE_GAP = Math.PI / 3;

const group = (id: string) => id.split(".").slice(0, id.startsWith("system.") ? 2 : 1).join(".");

export const ReflexionView = Html.component({
  name: "ReflexionView",
  props: Schema.Struct({ level: Schema.String, ...ReflexionLevel.fields }),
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
    const curves = arrows.map((a) => {
      const p = pos.get(a.from)!, q = pos.get(a.to)!;
      const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      const qx = mx + (cx - mx) * 0.45 + (-dy / len) * 10, qy = my + (cy - my) * 0.45 + (dx / len) * 10;
      return { a, p, q, qx, qy, spoke: Math.atan2(qy - q.y, qx - q.x) };
    });
    for (const to of new Set(arrows.map((a) => a.to))) {
      const q = pos.get(to)!, inward = Math.atan2(cy - q.y, cx - q.x);
      const into = curves.filter((c) => c.a.to === to).map((c) => ({ c, rel: Math.atan2(Math.sin(c.spoke - inward), Math.cos(c.spoke - inward)) })).sort((x, y) => x.rel - y.rel);
      let prev = -Infinity;
      const spread = into.map(({ rel }) => (prev = Math.max(rel, prev + MIN_SPOKE_GAP)));
      const recentre = (spread.at(-1)! - into.at(-1)!.rel) / 2;
      into.forEach(({ c }, i) => (c.spoke = inward + spread[i]! - recentre));
    }
    const lines = curves.map(({ a, p, q, qx, qy, spoke }) => {
      const [sx, sy] = shrink(p.x, p.y, qx, qy, 8);
      const at = (d: number) => `${q.x + d * Math.cos(spoke)},${q.y + d * Math.sin(spoke)}`;
      const on = model.focus !== null && (a.from === model.focus || a.to === model.focus);
      return h.path
        .class(`rx-arrow ${a.cls}${a.weak ? " weak" : ""}${a.total ? "" : " empty"}${on ? " on" : ""}`)
        .attrs({ d: `M${sx},${sy} C${qx},${qy} ${at(40)} ${at(9)}`, "stroke-width": (1 + 3 * Math.sqrt(a.total / max)).toFixed(2), "marker-end": `url(#rx-head-${level}-${a.cls})` })
        .on("click", ViewMessage.ClickedArrow({ row: a.row }));
    });
    const dots = sorted.map((n) => {
      const p = pos.get(n.id)!;
      const right = Math.cos(p.a) >= 0, deg = (p.a * 180) / Math.PI + (right ? 0 : 180);
      return h.g.class("rx-node").attr("tabindex", "0")
        .on("mouseenter", ViewMessage.EnteredNode({ id: n.id })).on("mouseleave", ViewMessage.LeftNode())
        .on("focus", ViewMessage.EnteredNode({ id: n.id })).on("blur", ViewMessage.LeftNode())
        .children(
          h.circle.attrs({ cx: String(p.x), cy: String(p.y), r: "6", style: `fill: var(--series-${(p.g % 10) + 1})` }),
          h.svgText.attrs({ x: String(right ? 12 : -12), y: "4", transform: `translate(${p.x},${p.y}) rotate(${deg})`, "text-anchor": right ? "start" : "end" }).children(n.label),
        );
    });
    const short = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
    const focused = nodes.find((n) => n.id === model.focus);
    const caption = focused
      ? `${focused.title}: ${arrows.filter((a) => a.from === focused.id || a.to === focused.id).map((a) => `${a.cls} ${short(a.from)} → ${short(a.to)}${a.total ? ` (${a.total})` : ""}`).join("; ") || "no arrows"}`
      : "Hover or focus an element to isolate its arrows; select an arrow for its evidence.";
    return h.div.children(h.svg.class(model.focus ? "focus" : "").attrs({ role: "img", "aria-label": `Reflexion arrows between ${level}s`, viewBox: `0 0 ${W} ${H}` }).children(
      h.defs.children(...CLASSES.map((c) =>
        h.marker.attrs({ id: `rx-head-${level}-${c}`, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "9", markerHeight: "9", markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" })
          .children(h.path.class(`rx-head ${c}`).attr("d", "M0,0 L10,5 L0,10 z")))),
      h.g.children(...lines),
      h.g.children(...dots),
    ), h.p.class("ui-caption rx-caption").children(caption));
  },
});

const Filter = Schema.Struct({ ...(Object.fromEntries(CLASSES.map((c) => [c, Schema.Boolean])) as Record<(typeof CLASSES)[number], typeof Schema.Boolean>), weak: Schema.Boolean, query: Schema.String });

const FilterPage = Mount.make("FilterPage", { args: Filter.fields }, (node: HTMLElement, _args, changes) =>
  Stream.runForEach(changes, (f) => Effect.sync(() => {
    const article = node.closest("article")!;
    for (const cls of CLASSES) article.classList.toggle(`rx-hide-${cls}`, !f[cls]);
    article.classList.toggle("rx-hide-weak", !f.weak);
    const text = f.query.toLowerCase();
    for (const tr of article.querySelectorAll<HTMLElement>(".rx-table tbody tr")) tr.style.display = (tr.textContent ?? "").toLowerCase().includes(text) ? "" : "none";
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
  init: () => ({ ...(Object.fromEntries(CLASSES.map((c) => [c, true])) as Record<(typeof CLASSES)[number], boolean>), weak: true, query: "" }),
  update: {
    ToggledClass: ($, { cls, on }) => $.set({ ...$.model, [cls]: on }),
    ToggledWeak: ($, { on }) => $.evolve({ weak: on }),
    TypedFilter: ($, { query }) => $.evolve({ query }),
  },
  view: (h, model) =>
    h.div.class("filter rx-controls").onMount(FilterPage(model)).children(
      ...CLASSES.map((cls) => h.label.children(h.input.attrs({ type: "checkbox" }).checked(model[cls]).on("change", ({ checked }) => FilterMessage.ToggledClass({ cls, on: checked })), ` ${REFLEXION_CLASS_LABELS[cls]}`)),
      h.label.children(h.input.attrs({ type: "checkbox" }).checked(model.weak).on("change", ({ checked }) => FilterMessage.ToggledWeak({ on: checked })), " weak arrows"),
      h.input.attrs({ type: "search", placeholder: "Filter rows", "aria-label": "Filter rows" }).value(model.query).on("input", ({ value }) => FilterMessage.TypedFilter({ query: value })),
    ),
});
