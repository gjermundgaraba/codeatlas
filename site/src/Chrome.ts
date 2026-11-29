import { Component, Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const THEME_KEY = "atlas-theme";
const Theme = Schema.Literals(["", "light", "dark"]);
type Theme = typeof Theme.Type;

export const savedTheme = (): Theme => {
  const pick = (t: string | null | undefined) => (Schema.is(Theme)(t) ? t : undefined);
  const asked = pick(new URLSearchParams(location.search).get("theme"));
  if (asked !== undefined) return asked;
  try { return pick(localStorage.getItem(THEME_KEY)) ?? ""; } catch { return ""; }
};

const setTheme = (doc: Document, t: Theme) => {
  if (t) doc.documentElement.dataset.theme = t; else delete doc.documentElement.dataset.theme;
};

/** Puts the chosen theme on the page and its views; a choice after the first is also saved. */
const ApplyTheme = Mount.make("ApplyTheme", { args: { theme: Theme } }, (node: HTMLElement, _args, changes) => {
  let chosen = false;
  return Stream.runForEach(changes, ({ theme }) => Effect.sync(() => {
    const doc = node.ownerDocument;
    setTheme(doc, theme);
    if (!chosen) { chosen = true; return; }
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
    for (const f of doc.querySelectorAll<HTMLIFrameElement>("iframe.view")) {
      try { if (f.contentDocument) setTheme(f.contentDocument, theme); } catch {}
    }
  })).pipe(Effect.as(Component.noop));
});

const ThemeMessage = UiSchema.TaggedEnum({ ChoseTheme: { theme: Theme } });

export const ThemeSwitch = Html.component({
  name: "ThemeSwitch",
  props: Schema.Struct({ theme: Theme }),
  model: Schema.Struct({ theme: Theme }),
  message: ThemeMessage,
}).make({
  init: ({ props }) => ({ theme: props.theme }),
  update: { ChoseTheme: ($, { theme }) => $.evolve({ theme }) },
  view: (h, model) =>
    h.span.onMount(ApplyTheme({ theme: model.theme })).children(
      "Theme ",
      ...([["", "system"], ["light", "light"], ["dark", "dark"]] as const).map(([t, label]) =>
        h.button.attrs({ "aria-pressed": String(model.theme === t) }).on("click", ThemeMessage.ChoseTheme({ theme: t })).children(label),
      ),
    ),
});

const ToggleClass = Mount.make(
  "ToggleClass",
  { args: { selector: Schema.String, className: Schema.String, on: Schema.Boolean } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ selector, className, on }) => Effect.sync(() => {
      node.ownerDocument.querySelector(selector)?.classList.toggle(className, on);
    })).pipe(Effect.as(Component.noop)),
);

const MenuMessage = UiSchema.TaggedEnum({ ClickedMenu: {} });

/** The narrow-screen button that slides the side nav in and out. */
export const MenuToggle = Html.component({ name: "MenuToggle", model: Schema.Struct({ open: Schema.Boolean }), message: MenuMessage }).make({
  init: () => ({ open: false }),
  update: { ClickedMenu: ($) => $.evolve({ open: !$.model.open }) },
  view: (h, model) =>
    h.button.class("ui-btn outline sm menu-toggle").attrs({ "aria-expanded": String(model.open) })
      .onMount(ToggleClass({ selector: "nav.side", className: "open", on: model.open }))
      .on("click", MenuMessage.ClickedMenu())
      .children("Menu"),
});

const BadgesMessage = UiSchema.TaggedEnum({ ToggledBadges: { on: Schema.Boolean } });

/** Shows or hides the verifier's verdict badges on a page. */
export const BadgeToggle = Html.component({ name: "BadgeToggle", model: Schema.Struct({ on: Schema.Boolean }), message: BadgesMessage }).make({
  init: () => ({ on: true }),
  update: { ToggledBadges: ($, { on }) => $.evolve({ on }) },
  view: (h, model) =>
    h.label.onMount(ToggleClass({ selector: "body", className: "badges-off", on: !model.on })).children(
      h.input.attrs({ type: "checkbox" }).checked(model.on).on("change", ({ checked }) => BadgesMessage.ToggledBadges({ on: checked })),
      " show verdicts",
    ),
});

const FilterRows = Mount.make("FilterRows", { args: { table: Schema.String, query: Schema.String } }, (node: HTMLElement, _args, changes) =>
  Stream.runForEach(changes, ({ table, query }) => Effect.sync(() => {
    const v = query.toLowerCase();
    for (const tr of node.ownerDocument.querySelectorAll<HTMLElement>(`#${CSS.escape(table)} tbody tr`)) {
      tr.style.display = (tr.textContent ?? "").toLowerCase().includes(v) ? "" : "none";
    }
  })).pipe(Effect.as(Component.noop)));

const FilterMessage = UiSchema.TaggedEnum({ TypedFilter: { query: Schema.String } });

/** A search box that hides the rows of a static table that don't contain its text. */
export const TableFilter = Html.component({
  name: "TableFilter",
  props: Schema.Struct({ table: Schema.String, placeholder: Schema.String }),
  model: Schema.Struct({ query: Schema.String }),
  message: FilterMessage,
}).make({
  init: () => ({ query: "" }),
  update: { TypedFilter: ($, { query }) => $.evolve({ query }) },
  view: (h, model) =>
    h.input
      .attrs({ type: "search", placeholder: h.props.placeholder, "aria-label": h.props.placeholder })
      .value(model.query)
      .onMount(FilterRows({ table: h.props.table, query: model.query }))
      .on("input", ({ value }) => FilterMessage.TypedFilter({ query: value })),
});
