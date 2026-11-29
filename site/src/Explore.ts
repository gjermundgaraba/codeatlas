import { Command, Component, Head, Mount, UiSchema, type View } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AnswerView } from "../../lib/answer-view.ts";
import { QUESTION, QUESTIONS, ask, catalog, cliLine, resolveThing } from "../../lib/query-core.ts";
import { FillEvidence, type ExploreFacts } from "./ExploreFacts.ts";

const Query = Schema.Struct({ q: Schema.String, thing: Schema.String, to: Schema.String, focus: Schema.String, types: Schema.Boolean, tests: Schema.Boolean, depth: Schema.String });
type Query = typeof Query.Type;
const Field = Schema.Literals(["thing", "to"]);
type Field = typeof Field.Type;
const Combo = Schema.Struct({ text: Schema.String, open: Schema.Boolean, active: Schema.Number });
const History = Schema.Literals(["push", "replace"]);

const readQuery = (search: string): Query => {
  const p = Object.fromEntries(new URLSearchParams(search));
  return { q: QUESTION[p.q ?? ""] ? p.q! : "uses", thing: p.thing || p.from || "", to: p.to || "", focus: p.focus || "", types: p.types === "1", tests: p.tests === "1", depth: p.depth || "" };
};
const urlOf = (s: Query) => {
  const u = new URLSearchParams({ q: s.q });
  for (const k of ["thing", "to", "focus", "depth"] as const) if (s[k]) u.set(k, s[k]);
  for (const k of ["types", "tests"] as const) if (s[k]) u.set(k, "1");
  return `?${u}`;
};

const GoTo = Command.make("GoTo", { args: { url: Schema.String, history: History, top: Schema.Boolean } }, ({ url, history: how, top }) => Effect.sync(() => {
  if (how === "push") history.pushState(null, "", url); else history.replaceState(null, "", url);
  if (top) scrollTo({ top: 0 });
  return Component.noop;
}));

const Message = UiSchema.TaggedEnum({
  Went: { query: Query, history: History },
  Navigated: { search: Schema.String },
  FollowedLink: { search: Schema.String },
  Typed: { field: Field, text: Schema.String },
  Focused: { field: Field },
  Closed: { field: Field },
  Moved: { field: Field, by: Schema.Number },
  Entered: { field: Field },
});
type Message = typeof Message.Type;

// Links inside answers and the start chips ask about another thing without reloading the page; back and forward reread the URL.
const WatchNavigation = Mount.makeStream("WatchNavigation", { args: {} }, (node: HTMLElement) =>
  Stream.callback<Message>(Effect.fnUntraced(function* (queue) {
    const win = node.ownerDocument.defaultView!;
    const click = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a.qa-node, a.qa-thing, a.qx-chip, .qa-error a") : null;
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const u = new URL(a.href, win.location.href);
      if (u.pathname !== win.location.pathname) return;
      e.preventDefault();
      Queue.offerUnsafe(queue, Message.FollowedLink({ search: u.search }));
    };
    const pop = () => Queue.offerUnsafe(queue, Message.Navigated({ search: win.location.search }));
    yield* Effect.acquireRelease(
      Effect.sync(() => { node.addEventListener("click", click); win.addEventListener("popstate", pop); }),
      () => Effect.sync(() => { node.removeEventListener("click", click); win.removeEventListener("popstate", pop); }),
    );
  })));

const KIND_RANK: Record<string, number> = { service: 0, external: 1, layer: 2, module: 3, component: 3, class: 4, function: 5, variable: 5, file: 6, interface: 7, typealias: 8 };
const Option = Html.ref("ExploreOption", "div");

/** The Explore page: pick a thing, pick a question, read the answer. The state lives in the URL, so every answer is a link. */
export const Explore = ({ data, ix, cite }: ExploreFacts) => {
  const things = catalog(ix);
  const byQ = new Map(things.map((x) => [x.q, x]));
  const labelOf = (q: string) => byQ.get(q)?.label ?? q.replace(/^(module|file|component|unit):/, "");
  const isService = (q: string) => !!resolveThing(ix, q).ids?.some((id) => ix.nodes.get(id)?.service || ix.nodes.get(id)?.kind === "External");
  const search = (text: string, tests: boolean) => {
    const t = text.trim().toLowerCase();
    if (!t) return [];
    const scored: [number, number, number, number, (typeof things)[number]][] = [];
    for (const x of things) {
      if (x.test && !tests) continue;
      const l = x.label.toLowerCase();
      const s = l === t ? 0 : l.startsWith(t) ? 1 : l.includes(t) ? 2 : x.q.toLowerCase().includes(t) ? 3 : -1;
      if (s >= 0) scored.push([s, KIND_RANK[x.kind] ?? 9, -(x.uses ?? 0), x.label.length, x]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
    return scored.slice(0, 30).map((x) => x[4]);
  };
  const arrive = (query: Query) => ({ query, combos: { thing: { text: query.thing ? labelOf(query.thing) : "", open: false, active: -1 }, to: { text: query.to ? labelOf(query.to) : "", open: false, active: -1 } } });
  const missingArgs = (query: Query) => QUESTION[query.q].args.filter((k) => !query[k]);
  const answerOf = (query: Query) => missingArgs(query).length ? null : ask(ix, query.q, { thing: query.thing, to: query.to, focus: query.focus }, { types: query.types, tests: query.tests, ...(query.depth ? { depth: query.depth } : {}) });

  return Html.component({
    name: "Explore",
    model: Schema.Struct({ query: Query, combos: Schema.Struct({ thing: Combo, to: Combo }) }),
    message: Message,
  }).make({
    init: () => arrive(readQuery(location.search)),
    update: {
      Went: ($, { query, history }) => $.set(arrive(query)).run(GoTo.make({ url: urlOf(query), history, top: false })),
      Navigated: ($, { search }) => $.set(arrive(readQuery(search))),
      FollowedLink: ($, { search }) => {
        const p = readQuery(search);
        const query = { ...$.model.query, q: new URLSearchParams(search).get("q") ? p.q : $.model.query.q, thing: p.thing };
        return $.set(arrive(query)).run(GoTo.make({ url: urlOf(query), history: "push", top: true }));
      },
      Typed: ($, { field, text }) => $.evolve({ combos: { ...$.model.combos, [field]: { text, open: true, active: 0 } } }),
      Focused: ($, { field }) => {
        const c = $.model.combos[field];
        return c.text ? $.evolve({ combos: { ...$.model.combos, [field]: { ...c, open: true, active: 0 } } }) : $.model;
      },
      Closed: ($, { field }) => $.evolve({ combos: { ...$.model.combos, [field]: { ...$.model.combos[field], open: false, active: -1 } } }),
      Moved: ($, { field, by }) => {
        const c = $.model.combos[field];
        const n = search(c.text, $.model.query.tests).length;
        if (!n) return $.model;
        const active = ((c.open ? c.active : 0) + by + n) % n;
        return $.evolve({ combos: { ...$.model.combos, [field]: { ...c, open: true, active } } }).run(HtmlCommand.scrollIntoView(Option.at(`${field}-${active}`), () => Component.noop, { block: "nearest" }));
      },
      Entered: ($, { field }) => {
        const c = $.model.combos[field];
        const pick = c.open ? search(c.text, $.model.query.tests)[c.active] : undefined;
        const query = { ...$.model.query, [field]: pick ? pick.q : c.text.trim() };
        return $.set(arrive(query)).run(GoTo.make({ url: urlOf(query), history: "push", top: false }));
      },
    },
    head: ({ model }) => {
      const a = answerOf(model.query);
      return [Head.title(`${(a && a.error === undefined ? a.title : undefined) ?? "Explore"} · ${data.name} atlas`)];
    },
    view: (h, { query, combos }) => {
      const spec = QUESTION[query.q];
      const go = (patch: Partial<Query>, history: "push" | "replace" = "push") => Message.Went({ query: { ...query, ...patch }, history });

      const combo = (field: Field, id: string, placeholder: string) => {
        const c = combos[field];
        const items = c.open ? search(c.text, query.tests) : [];
        const list = `${id}-sugg`;
        return h.div.class("qx-combo").children(
          h.input.attrs({ id, type: "search", autocomplete: "off", spellcheck: "false", placeholder, role: "combobox", "aria-expanded": String(items.length > 0), "aria-controls": list }).value(c.text)
            .on("input", ({ value }) => Message.Typed({ field, text: value }))
            .on("focus", Message.Focused({ field }))
            .on("blur", Message.Closed({ field }))
            .on("keydown", ({ key }) =>
              key === "ArrowDown" ? Message.Moved({ field, by: 1 }) : key === "ArrowUp" ? Message.Moved({ field, by: -1 }) : key === "Enter" ? Message.Entered({ field }) : key === "Escape" ? Message.Closed({ field }) : undefined, { preventDefault: true }),
          h.div.class(`qx-sugg${items.length ? " open" : ""}`).attrs({ id: list, role: "listbox" }).children(...items.map((x, i) =>
            h.div.ref(Option.at(`${field}-${i}`)).class(i === c.active ? "active" : "").attrs({ role: "option", id: `${list}-${i}`, "aria-selected": String(i === c.active) })
              .on("pointerdown", go({ [field]: x.q }), { preventDefault: true })
              .children(h.b(x.label), h.span.class("qa-kind").children(x.kind), h.span.class("sub").children(x.sub ?? "")))),
        );
      };

      const named = (q: string, quoted = false) => (q ? h.b(quoted ? `“${q}”` : labelOf(q)) : h.span.class("ph").children("…"));
      const service = query.thing !== "" && isService(query.thing);
      const questions = QUESTIONS.map((x) => {
        const off = x.needs === "service" && query.thing !== "" && !service;
        const text = x.ask.split(/(\{thing\}|\{to\}|\{focus\})/).map((s) => (s === "{thing}" ? named(query.thing) : s === "{to}" ? named(query.to) : s === "{focus}" ? named(query.focus, true) : s));
        return h.button.attrs({ type: "button", role: "radio", "aria-checked": String(x.q === query.q), ...(off ? { title: "Only for Effect services and externals" } : {}) }).disabled(off)
          .on("click", go({ q: x.q }))
          .children(h.span.class("t").children(...text), h.span.class("h").children(x.help));
      });
      const opt = (o: string, ...children: View.Input<Message>[]) => h.label.attr("data-o", o).attr("hidden", spec.opts.includes(o) ? undefined : "").children(...children);

      const missing = missingArgs(query);
      const a = answerOf(query);
      const href = (thing: string) => urlOf({ ...query, q: spec.args.includes("thing") && !(spec.needs === "service" && !isService(thing)) ? query.q : "uses", thing });
      const opts = { types: query.types, tests: query.tests, ...(query.depth ? { depth: query.depth } : {}) };

      const start = () => {
        const top = (pred: (x: (typeof things)[number]) => boolean, n: number) => things.filter((x) => !x.test && pred(x)).sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0)).slice(0, n);
        const chips = (xs: typeof things) => h.div.class("qx-chips").children(...xs.map((x) =>
          h.a.class("qx-chip").attrs({ href: urlOf({ ...query, thing: x.q }), title: x.sub ?? x.q }).children(x.label, h.span.class("qa-kind").children(x.kind))));
        const services = top((x) => x.kind === "service" || x.kind === "external", 10);
        const decls = top((x) => !["module", "file", "component", "service", "external", "layer"].includes(x.kind), 10);
        const mods = things.filter((x) => x.kind === "module" && !x.test).sort((a, b) => parseInt(b.sub ?? "") - parseInt(a.sub ?? "")).slice(0, 8);
        return h.div.children(
          h.h2("Start with"),
          services.length ? h.p.class("qx-h").children("Most used services") : "", services.length ? chips(services) : "",
          h.p.class("qx-h").children("Most used declarations"), chips(decls),
          h.p.class("qx-h").children("Largest modules"), chips(mods),
        );
      };

      return h.div.onMount(WatchNavigation({})).children(
        h.div.class("qx-form").children(
          h.div.class("qx-pick").attr("hidden", spec.args.includes("thing") ? undefined : "").children(h.label.attr("for", "qx-thing").children("About"), combo("thing", "qx-thing", "A declaration, file, module, service or external")),
          h.div.class("qx-questions").attrs({ role: "radiogroup", "aria-label": "Question" }).children(...questions),
          h.div.class("qx-pick").attr("hidden", spec.args.includes("to") ? undefined : "").children(h.label.attr("for", "qx-to").children("Target"), combo("to", "qx-to", "The other thing")),
          h.div.class("qx-pick").attr("hidden", spec.args.includes("focus") ? undefined : "").children(
            h.label.attr("for", "qx-focus").children("Words"),
            h.input.attrs({ id: "qx-focus", type: "search", placeholder: "e.g. retry backoff" }).value(query.focus).on("change", ({ value }) => go({ focus: value.trim() })),
          ),
          h.div.class("qx-opts").children(
            opt("types", h.input.attrs({ type: "checkbox" }).checked(query.types).on("change", ({ checked }) => go({ types: checked }, "replace")), " count type-only references"),
            opt("tests", h.input.attrs({ type: "checkbox" }).checked(query.tests).on("change", ({ checked }) => go({ tests: checked }, "replace")), " include tests"),
            opt("depth", "depth ", h.input.attrs({ type: "number", min: "1", max: "99", placeholder: "all" }).value(query.depth).on("change", ({ value }) => go({ depth: value }, "replace"))),
          ),
        ),
        h.section.class("qa").attrs({ id: "qx-answer", "aria-live": "polite" }).onMount(FillEvidence({ answer: urlOf(query) })).children(
          a
            ? [h.h2.class("qa-title").children((a.error === undefined ? a.title : undefined) ?? spec.ask), ...AnswerView(h, ix, a, { cite, href })]
            : h.p.class("ui-muted").children(missing.includes("thing") ? "Type a name above or pick one below." : missing.includes("to") ? "Name the target too." : "Type a few words."),
        ),
        h.p.class("qa-cli").children(a ? h.code(cliLine(query.q, { thing: query.thing, to: query.to, focus: query.focus }, opts)) : ""),
        query.thing || !spec.args.includes("thing") ? "" : start(),
      );
    },
  });
};
