import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const Edges = Schema.Struct({ left: Schema.Boolean, right: Schema.Boolean });
type Edges = typeof Edges.Type;

const Message = UiSchema.TaggedEnum({ Scrolled: { edges: Edges }, Panned: { by: Schema.Number } });

const Scroller = Mount.makeStream("Scroller", { args: { n: Schema.Number, by: Schema.Number } }, (node: HTMLElement, _args, changes) =>
  Stream.callback<Edges>(Effect.fnUntraced(function* (queue) {
    const s = node.closest("figure")!.querySelector<HTMLElement>(".dg-scroll")!;
    const send = () => Queue.offerUnsafe(queue, { left: s.scrollLeft > 0, right: Math.ceil(s.scrollLeft + s.clientWidth) < s.scrollWidth });
    yield* Effect.acquireRelease(Effect.sync(() => s.addEventListener("scroll", send, { passive: true })), () => Effect.sync(() => s.removeEventListener("scroll", send)));
    const ro = yield* Effect.acquireRelease(Effect.sync(() => new ResizeObserver(send)), (ro) => Effect.sync(() => ro.disconnect()));
    ro.observe(s);
    yield* Effect.forkScoped(Stream.runForEach(changes, ({ n, by }) => Effect.sync(() => { if (n) s.scrollBy({ left: by * 0.8 * s.clientWidth, behavior: "smooth" }); })));
  })));

export const DiagramPan = Html.component({
  name: "DiagramPan",
  model: Schema.Struct({ edges: Edges, n: Schema.Number, by: Schema.Number }),
  message: Message,
}).make({
  init: () => ({ edges: { left: false, right: false }, n: 0, by: 1 }),
  update: {
    Scrolled: ($, { edges }) => $.evolve({ edges }),
    Panned: ($, { by }) => $.evolve({ n: (n) => n + 1, by }),
  },
  view: (h, model) => {
    const { left, right } = model.edges;
    const button = (by: number, label: string, text: string, enabled: boolean) =>
      h.button.class("ui-btn outline sm").attr("aria-label", label).disabled(!enabled).on("click", Message.Panned({ by })).children(text);
    return h.div
      .onMount(Scroller({ n: model.n, by: model.by }).pipe(Mount.map((edges) => Message.Scrolled({ edges }))))
      .children(left || right ? h.div.class("ui-row").children(h.span.class("ui-label").children("Wider than the page"), button(-1, "Scroll the diagram left", "‹", left), button(1, "Scroll the diagram right", "›", right)) : "");
  },
});
