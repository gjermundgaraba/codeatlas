import { Component, Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const ShowChapter = Mount.make("ShowChapter", { args: { at: Schema.Number } }, (node: HTMLElement, _args, changes) =>
  Stream.runForEach(changes, ({ at }) => Effect.sync(() => {
    const page = node.closest("article")!;
    const chapters = [...page.querySelectorAll<HTMLElement>("section.chapter")];
    chapters.forEach((c, i) => { c.hidden = i !== at; });
    const lit = new Set<string>(JSON.parse(chapters[at]!.dataset.lit!));
    const figure = page.querySelector<HTMLElement>(`#${node.closest<HTMLElement>("[data-for]")!.dataset.for}`);
    if (!figure) return;
    figure.classList.toggle("playing", lit.size > 0);
    for (const el of figure.querySelectorAll<SVGElement>("[data-node]")) el.classList.toggle("lit", lit.has(el.dataset.node!));
    for (const el of figure.querySelectorAll<SVGElement>("[data-from]")) el.classList.toggle("lit", lit.has(el.dataset.from!) && lit.has(el.dataset.to!));
  })).pipe(Effect.as(Component.noop)));

const Message = UiSchema.TaggedEnum({ Stepped: { by: Schema.Number } });

export const Chapters = Html.component({
  name: "Chapters",
  props: Schema.Struct({ count: Schema.Number }),
  model: Schema.Struct({ at: Schema.Number }),
  message: Message,
}).make({
  init: () => ({ at: 0 }),
  update: { Stepped: ($, { by }) => $.evolve({ at: (at) => Math.max(0, Math.min($.props.count - 1, at + by)) }) },
  view: (h, model) =>
    h.div.class("ui-row").onMount(ShowChapter({ at: model.at })).children(
      h.button.class("ui-btn outline sm").attr("aria-label", "Previous chapter").disabled(model.at === 0).on("click", Message.Stepped({ by: -1 })).children("‹ Prev"),
      h.button.class("ui-btn outline sm").attr("aria-label", "Next chapter").disabled(model.at >= h.props.count - 1).on("click", Message.Stepped({ by: 1 })).children("Next ›"),
      h.span.class("ui-label ui-num").attr("aria-live", "polite").children(`Chapter ${model.at + 1} of ${h.props.count}`),
    ),
});
