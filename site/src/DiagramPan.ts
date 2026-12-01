import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const Edges = Schema.Struct({ left: Schema.Boolean, right: Schema.Boolean });
type Edges = typeof Edges.Type;

const Message = UiSchema.TaggedEnum({ Scrolled: { edges: Edges } });

const listen = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, f: (e: HTMLElementEventMap[K]) => void) =>
  Effect.acquireRelease(Effect.sync(() => el.addEventListener(type, f)), () => Effect.sync(() => el.removeEventListener(type, f)));

const Scroller = Mount.makeStream("Scroller", {}, (node: HTMLElement) =>
  Stream.callback<Edges>(Effect.fnUntraced(function* (queue) {
    const s = node.closest("figure")!.querySelector<HTMLElement>(".dg-scroll")!;
    const send = () => Queue.offerUnsafe(queue, { left: s.scrollLeft > 0, right: Math.ceil(s.scrollLeft + s.clientWidth) < s.scrollWidth });
    yield* listen(s, "scroll", send);
    yield* listen(node, "click", (e) => {
      const by = Number((e.target as Element).closest<HTMLElement>("[data-by]")?.dataset.by);
      if (by) s.scrollBy({ left: by * 0.8 * s.clientWidth, behavior: "smooth" });
    });
    const ro = yield* Effect.acquireRelease(Effect.sync(() => new ResizeObserver(send)), (ro) => Effect.sync(() => ro.disconnect()));
    ro.observe(s);
  })));

export const DiagramPan = Html.component({ name: "DiagramPan", model: Schema.Struct({ edges: Edges }), message: Message }).make({
  init: () => ({ edges: { left: false, right: false } }),
  update: { Scrolled: ($, { edges }) => $.evolve({ edges }) },
  view: (h, model) => {
    const { left, right } = model.edges;
    const button = (by: number, label: string, text: string, enabled: boolean) =>
      h.button.class("ui-btn outline sm").attrs({ "aria-label": label, "data-by": String(by) }).disabled(!enabled).children(text);
    return h.div
      .onMount(Scroller().pipe(Mount.map((edges) => Message.Scrolled({ edges }))))
      .children(left || right ? h.div.class("ui-row").children(h.span.class("ui-label").children("Wider than the page"), button(-1, "Scroll the diagram left", "‹", left), button(1, "Scroll the diagram right", "›", right)) : "");
  },
});
