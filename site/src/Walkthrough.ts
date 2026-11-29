import { Component, Mount, UiSchema, type View } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const Boundary = Schema.Struct({ kind: Schema.String, note: Schema.String });
const WtNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: Schema.String,
  ref: Schema.String,
  gh: Schema.String,
  text: Schema.String,
  code: Schema.Array(Schema.NullOr(Schema.Tuple([Schema.Number, Schema.String]))),
  boundary: Schema.optional(Boundary),
});
const WtStep = Schema.Struct({ ...WtNode.fields, out: Schema.String, branches: Schema.Array(WtNode) });
const Question = Schema.Struct({ q: Schema.String, options: Schema.Array(Schema.String), answer: Schema.Number, why: Schema.String, node: Schema.String });
export const WalkthroughSpec = Schema.Struct({
  title: Schema.String,
  omits: Schema.String,
  default: Schema.String,
  steps: Schema.Array(WtStep),
  quiz: Schema.Array(Question),
});
export type WalkthroughSpec = typeof WalkthroughSpec.Type;
type WtNode = typeof WtNode.Type;

const Box = Schema.Struct({ l: Schema.Number, r: Schema.Number, t: Schema.Number, b: Schema.Number, m: Schema.Number });
const Layout = Schema.Struct({ width: Schema.Number, height: Schema.Number, boxes: Schema.Record(Schema.String, Box) });
type Layout = typeof Layout.Type;

const BOUNDARY: Record<string, string> = { queue: "queue", callback: "callback", dynamic: "runtime dispatch", unresolved: "unresolved", handoff: "handoff" };
const NEXT_KEYS: Record<string, "next" | "prev" | "first" | "last"> = { ArrowDown: "next", ArrowRight: "next", ArrowUp: "prev", ArrowLeft: "prev", Home: "first", End: "last" };
const NodeButton = Html.ref("WalkthroughNode", "button");

const MeasureBoxes = Mount.makeStream("MeasureBoxes", { args: { selected: Schema.String } }, (flow: HTMLElement, _args, changes) =>
  Stream.callback<Layout>(Effect.fnUntraced(function* (queue) {
    const send = () => requestAnimationFrame(() => {
      const box = flow.getBoundingClientRect();
      const boxes: Record<string, typeof Box.Type> = {};
      for (const el of flow.querySelectorAll<HTMLElement>("[data-id]")) {
        const e = el.getBoundingClientRect();
        boxes[el.dataset.id!] = { l: e.left - box.left, r: e.right - box.left, t: e.top - box.top, b: e.bottom - box.top, m: (e.top + e.bottom) / 2 - box.top };
      }
      Queue.offerUnsafe(queue, { width: box.width, height: box.height, boxes });
    });
    const ro = yield* Effect.acquireRelease(Effect.sync(() => new ResizeObserver(send)), (ro) => Effect.sync(() => ro.disconnect()));
    ro.observe(flow);
    yield* Effect.forkScoped(Stream.runForEach(changes, () => Effect.sync(send)));
  })));

const Message = UiSchema.TaggedEnum({
  Selected: { id: Schema.String },
  Moved: { id: Schema.String, to: Schema.Literals(["next", "prev", "first", "last"]) },
  Stepped: { by: Schema.Number },
  Answered: { q: Schema.Number, option: Schema.Number },
  ShowedInPath: { id: Schema.String },
  ResetQuiz: {},
  Measured: { layout: Layout },
});

const focusNode = (id: string) => HtmlCommand.focus(NodeButton.at(id), () => Component.noop);

export const Walkthrough = Html.component({
  name: "Walkthrough",
  props: WalkthroughSpec,
  model: Schema.Struct({ selected: Schema.String, answers: Schema.Record(Schema.String, Schema.Number), layout: Schema.NullOr(Layout) }),
  message: Message,
}).make({
  init: ({ props }) => ({ selected: props.default, answers: {}, layout: null }),
  update: {
    Selected: ($, { id }) => $.evolve({ selected: id }).run(focusNode(id)),
    Moved: ($, { id, to }) => {
      const order = $.props.steps.flatMap((s) => [s.id, ...s.branches.map((b) => b.id)]);
      const i = order.indexOf(id);
      const next = order[{ next: Math.min(i + 1, order.length - 1), prev: Math.max(i - 1, 0), first: 0, last: order.length - 1 }[to]];
      return $.evolve({ selected: next }).run(focusNode(next));
    },
    Stepped: ($, { by }) => {
      const main = $.props.steps.map((s) => s.id);
      const parent = $.props.steps.find((s) => s.branches.some((b) => b.id === $.model.selected));
      const i = main.indexOf(parent?.id ?? $.model.selected);
      const j = parent && by > 0 ? i + 1 : i + by;
      return $.evolve({ selected: main[Math.max(0, Math.min(main.length - 1, j))] });
    },
    Answered: ($, { q, option }) => (String(q) in $.model.answers ? $ : $.evolve({ answers: (a) => ({ ...a, [q]: option }) })),
    ShowedInPath: ($, { id }) => $.evolve({ selected: id }).run(focusNode(id), HtmlCommand.scrollIntoView(NodeButton.at(id), () => Component.noop, { block: "center" })),
    ResetQuiz: ($) => $.evolve({ answers: {} }),
    Measured: ($, { layout }) => $.evolve({ layout }),
  },
  view: (h, model) => {
    const d = h.props;
    const parent = d.steps.find((s) => s.branches.some((b) => b.id === model.selected));
    const selected = parent?.branches.find((b) => b.id === model.selected) ?? d.steps.find((s) => s.id === model.selected)!;
    const owner = parent?.id ?? selected.id;
    const index = d.steps.findIndex((s) => s.id === selected.id) + 1;
    const node = (n: WtNode, branch: boolean, k?: number) =>
      h.button.ref(NodeButton.at(n.id)).class(`node${branch ? " branch" : ""}${n.boundary ? " bound" : ""}`)
        .attrs({ "data-id": n.id, "aria-expanded": String(model.selected === n.id), "aria-controls": "detail" })
        .on("click", Message.Selected({ id: n.id }))
        .on("keydown", ({ key }) => (NEXT_KEYS[key] ? Message.Moved({ id: n.id, to: NEXT_KEYS[key] }) : undefined), { preventDefault: true })
        .children(
          h.span.class("n").children(k ? h.span.class("k").children(String(k)) : "", n.label),
          h.span.class("s").children(n.boundary ? h.span.class("bk").attr("title", "Static tracing stops here; the text explains how control gets across").children(BOUNDARY[n.boundary.kind] ?? n.boundary.kind) : "", n.sub),
        );
    const detail = (n: WtNode) =>
      h.div.class("detail ui-enter").attrs({ id: "detail", role: "region", "aria-label": n.label }).children(
        h.p.children(...prose(h, n.text)),
        n.boundary ? h.p.class("bnote").children(h.span.class("ui-status").attr("data-tone", "warning").children(BOUNDARY[n.boundary.kind] ?? n.boundary.kind), " ", ...prose(h, n.boundary.note)) : "",
        h.div.class("ref").children(n.gh && n.gh !== "#" ? h.a.attrs({ href: n.gh, target: "_blank", rel: "noopener" }).children(n.ref) : n.ref),
        h.pre.class("code").children(...n.code.map((l) => (l === null ? h.span.class("row").children(h.span.class("ln"), "…") : h.span.class("row").children(h.span.class("ln").children(String(l[0])), l[1] || " ")))),
      );
    const answered = Object.keys(model.answers).length;
    const right = d.quiz.filter((q, i) => model.answers[i] === q.answer).length;
    return h.div.children(
      h.div.class("ui-row controls").children(
        h.button.class("ui-btn outline sm").attrs({ id: "prev", "aria-label": "Previous step" }).on("click", Message.Stepped({ by: -1 })).children(chevron(h, "m15 18-6-6 6-6"), "Prev"),
        h.button.class("ui-btn outline sm").attrs({ id: "next", "aria-label": "Next step" }).on("click", Message.Stepped({ by: 1 })).children("Next", chevron(h, "m9 18 6-6-6-6")),
        h.span.class("ui-label ui-num").attr("id", "pos").children(parent ? `Side branch of step ${d.steps.indexOf(parent) + 1}` : `Step ${index} of ${d.steps.length}`),
      ),
      h.div.attrs({ id: "flow", role: "group", "aria-label": d.title })
        .onMount(MeasureBoxes({ selected: model.selected }).pipe(Mount.map((layout) => Message.Measured({ layout }))))
        .children(
          wires(h, d, model.layout),
          h.div.attr("id", "rows").children(...d.steps.flatMap((s, i) => [
            h.div.class("step").attr("data-step", s.id).children(node(s, false, i + 1), h.div.class("branches").children(...s.branches.map((b) => node(b, true))), owner === s.id ? detail(selected) : ""),
            i < d.steps.length - 1 ? h.div.class("gap").attr("title", s.out).children(s.out) : "",
          ])),
        ),
      h.p.class("ui-caption cap").children("Solid boxes are the main path, in order. Dashed boxes are side branches. Select a box for its explanation and the real code. ", ...prose(h, d.omits)),
      h.p.class("h").children("Check yourself"),
      h.div.attr("id", "quiz").children(...d.quiz.map((q, qi) => {
        const a = model.answers[qi];
        const done = a !== undefined;
        return h.div.class("q").children(
          h.p.children(`${qi + 1}. `, ...prose(h, q.q)),
          h.div.class("opts").children(...q.options.map((o, oi) =>
            h.button.class("ui-btn outline sm")
              .attrs({ ...(done && (oi === q.answer || oi === a) ? { "data-mark": oi === q.answer ? "right" : "wrong" } : {}), ...(done ? { "aria-disabled": "true" } : {}) })
              .on("click", Message.Answered({ q: qi, option: oi }))
              .children(h.span.children(...prose(h, o))))),
          done ? h.div.class("fb ui-enter").children(
            h.span.class("ui-status").attr("data-tone", a === q.answer ? "success" : "danger").children(a === q.answer ? "Right" : "Not quite"),
            h.span.class("ui-muted").children(...prose(h, q.why)), " ",
            h.button.class("linkbtn").on("click", Message.ShowedInPath({ id: q.node })).children("Show in the path"),
          ) : "",
        );
      })),
      h.div.class("ui-row").attr("style", "margin-top: 12px").children(
        h.span.class("ui-label ui-num").attr("id", "score").children(answered ? `${right} of ${answered} answered correctly${answered < d.quiz.length ? `, ${d.quiz.length - answered} to go` : ""}` : `${d.quiz.length} questions`),
        h.button.class("ui-btn outline sm").attr("id", "reset").on("click", Message.ResetQuiz()).children("Reset quiz"),
      ),
    );
  },
});

const prose = <M>(h: Html.H<M>, text: string): View.Input<M>[] => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? h.code.children(part) : part));

const chevron = <M>(h: Html.H<M>, d: string) =>
  h.i.class("sm").attrs({ "data-icon": "", "data-done": "1" }).children(
    h.svg.attrs({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }).children(h.path.attr("d", d)));

const wires = <M>(h: Html.H<M>, d: WalkthroughSpec, layout: Layout | null) => {
  const svg = h.svg.attrs({ id: "wires", "aria-hidden": "true", ...(layout ? { viewBox: `0 0 ${layout.width} ${layout.height}` } : {}) });
  if (!layout) return svg;
  const at = (id: string) => layout.boxes[id];
  const paths = d.steps.flatMap((st, i) => {
    const a = at(st.id);
    if (!a) return [];
    const next = i < d.steps.length - 1 ? at(d.steps[i + 1].id) : undefined;
    return [
      ...(next ? [h.path.attrs({ d: `M${a.l + 16},${a.b}V${next.t - 2}`, fill: "none", stroke: "var(--chart-1)", "stroke-width": "1.5", "marker-end": "url(#a-main)" })] : []),
      ...st.branches.flatMap((br) => {
        const b = at(br.id);
        if (!b) return [];
        const mx = (a.r + b.l) / 2;
        return [h.path.attrs({ d: `M${a.r},${a.m}H${mx}V${b.m}H${b.l - 2}`, fill: "none", stroke: "var(--muted-foreground)", "stroke-dasharray": "3 3", "marker-end": "url(#a-side)" })];
      }),
    ];
  });
  return svg.children(
    h.defs.children(...([["main", "var(--chart-1)"], ["side", "var(--muted-foreground)"]] as const).map(([k, fill]) =>
      h.marker.attrs({ id: `a-${k}`, viewBox: "0 0 6 6", refX: "5", refY: "3", markerWidth: "6", markerHeight: "6", markerUnits: "userSpaceOnUse", orient: "auto" }).children(h.path.attrs({ d: "M0,0L6,3L0,6z", fill })))),
    ...paths,
  );
};
