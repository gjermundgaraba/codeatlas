import { Mount, UiSchema } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Positioning } from "@effect/ui-kit";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { citedBy, evidence } from "./evidence.ts";
import type { Cited } from "../../lib/facts.ts";

const HOVER_DELAY = 150, LEAVE_DELAY = 250;

const Message = UiSchema.TaggedEnum({
  HoveredCite: { k: Schema.String },
  PressedCite: { k: Schema.String },
  LeftCite: {},
  Dismissed: {},
  ChangedPlacement: { placement: Positioning.Placement },
});
type Message = typeof Message.Type;

const WatchCitations = Mount.makeStream(
  "WatchCitations",
  { args: { open: Schema.NullOr(Schema.String) } },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<Message>(Effect.fnUntraced(function* (queue) {
      const doc = node.ownerDocument;
      let touched: HTMLElement | SVGElement | null = null, timer: ReturnType<typeof setTimeout> | undefined;
      const chipOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement | SVGElement>(".cite") : null);
      const known = (a: HTMLElement | SVGElement | null): a is HTMLElement | SVGElement => !!a && (!!evidence[a.dataset.k ?? ""] || !!a.dataset.f);
      const whenCited = (a: HTMLElement | SVGElement, f: () => void) => void citedBy(a).then((c) => { if (c) f(); });
      const later = (ms: number, f: () => void) => { clearTimeout(timer); timer = setTimeout(f, ms); };
      const emit = (m: Message) => Queue.offerUnsafe(queue, m);
      const press = (a: HTMLElement | SVGElement) => { clearTimeout(timer); touched = a; whenCited(a, () => emit(Message.PressedCite({ k: a.dataset.k! }))); };
      const on = <K extends keyof DocumentEventMap>(type: K, f: (e: DocumentEventMap[K]) => void) =>
        Effect.acquireRelease(
          Effect.sync(() => doc.addEventListener(type, f)),
          () => Effect.sync(() => { doc.removeEventListener(type, f); clearTimeout(timer); }),
        );
      const insidePopup = (t: EventTarget | null) => t instanceof Node && !!doc.getElementById("pop")?.contains(t);
      yield* on("click", (e) => {
        const a = chipOf(e.target);
        if (known(a)) { e.preventDefault(); press(a); }
        else if (!insidePopup(e.target)) emit(Message.Dismissed());
      });
      yield* on("pointerover", (e) => {
        if (e.pointerType && e.pointerType !== "mouse") return;
        const a = chipOf(e.target);
        if (known(a)) later(HOVER_DELAY, () => whenCited(a, () => { touched = a; emit(Message.HoveredCite({ k: a.dataset.k! })); }));
      });
      yield* on("pointerout", (e) => {
        if (chipOf(e.target)) later(LEAVE_DELAY, () => { if (!doc.querySelector("#pop:hover")) emit(Message.LeftCite()); });
      });
      yield* on("mouseout", (e) => {
        if (insidePopup(e.target) && !insidePopup(e.relatedTarget)) emit(Message.LeftCite());
      });
      yield* on("keydown", (e) => {
        const a = chipOf(e.target);
        if ((e.key === "Enter" || e.key === " ") && known(a)) { e.preventDefault(); press(a); }
      });
      yield* Stream.runForEach(changes, ({ open }) => Effect.sync(() => {
        const anchor = open !== null && touched?.dataset.k === open ? touched : null;
        for (const x of doc.querySelectorAll(".cite.active")) if (x !== anchor) x.classList.remove("active");
        anchor?.classList.add("active");
      })).pipe(Effect.forkScoped);
    })),
);

const tracking = Positioning.trackArgs({ align: "start", sideOffset: 6, collisionPadding: 12, topLayer: false }, {
  side: "bottom",
  anchorSelector: ".cite.active",
  collisionAvoidance: { side: "flip", align: "shift", fallbackAxisSide: "none" },
});

export const CitePopover = Html.component({
  name: "CitePopover",
  model: Schema.Struct({ open: Schema.NullOr(Schema.String), pinned: Schema.Boolean, placement: Schema.NullOr(Positioning.Placement) }),
  message: Message,
}).make({
  init: () => ({ open: null, pinned: false, placement: null }),
  update: {
    HoveredCite: ($, { k }) => ($.model.pinned ? $.model : $.evolve({ open: k })),
    PressedCite: ($, { k }) => ($.model.pinned && $.model.open === k ? $.evolve({ open: null, pinned: false }) : $.evolve({ open: k, pinned: true })),
    LeftCite: ($) => ($.model.pinned ? $.model : $.evolve({ open: null })),
    Dismissed: ($) => $.evolve({ open: null, pinned: false }),
    ChangedPlacement: ($, { placement }) => $.evolve({ placement }),
  },
  view: (h, model) => {
    const cited = model.open === null ? undefined : evidence[model.open];
    return h.div.onMount(WatchCitations({ open: model.open })).children(
      cited
        ? h.div
          .attrs({ id: "pop", role: "dialog", "aria-label": "Cited lines", style: Positioning.positionerStyle(tracking.positionMethod) })
          .onMount(Positioning.TrackPosition(tracking).pipe(Mount.map((placement) => Message.ChangedPlacement({ placement }))))
          .children(...panel(h, cited))
        : undefined,
    );
  },
  subscriptions: ({ model }) => [
    model.open !== null && HtmlSubscription.shortcuts([{ key: "Escape", message: Message.Dismissed(), whileTyping: true }]),
  ],
});

const panel = <M>(h: Html.H<M>, e: Cited) => {
  const where = e.hl ? `:${e.hl}` : `#L${e.start}${e.end !== e.start ? `-L${e.end}` : ""}`;
  return [
    h.header.children(
      h.b(e.path + where),
      h.span.children(e.sha ? `sha ${e.sha} · ` : "", e.gh && e.gh !== "#" ? h.a.attrs({ href: e.gh, target: "_blank", rel: "noopener" }).children("source") : ""),
    ),
    h.pre.class("src").children(
      ...e.lines.map((t, i) => h.div.class(e.hl === e.start + i ? "hl" : "").children(h.i(String(e.start + i)), t)),
      e.cut ? h.div.children(h.i("…"), `${e.cut} more lines`) : "",
    ),
    e.claims.length ? h.footer.children(...e.claims.slice(0, 3).map((c) => h.p(c))) : "",
  ];
};
