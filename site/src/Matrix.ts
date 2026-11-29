import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AnswerView } from "../../lib/answer-view.ts";
import { LEVELS, ask, matrix, type Matrix as MatrixData } from "../../lib/query-core.ts";
import { FillEvidence, type ExploreFacts } from "./ExploreFacts.ts";

const Pair = Schema.Struct({ i: Schema.Number, j: Schema.Number });

const Message = UiSchema.TaggedEnum({
  ChoseLevel: { level: Schema.String },
  ToggledTests: { on: Schema.Boolean },
  Opened: Pair.fields,
  Closed: {},
  Measured: { width: Schema.Number },
});

const SyncUrl = Command.make("SyncUrl", { args: { level: Schema.String, tests: Schema.Boolean } }, ({ level, tests }) => Effect.sync(() => {
  history.replaceState(null, "", `?level=${level}${tests ? "&tests=1" : ""}`);
  return Component.noop;
}));

const MeasureWidth = Mount.makeStream("MeasureWidth", { args: {} }, (node: HTMLElement) =>
  Stream.callback<typeof Message.Type>(Effect.fnUntraced(function* (queue) {
    const ro = yield* Effect.acquireRelease(Effect.sync(() => new ResizeObserver(() => Queue.offerUnsafe(queue, Message.Measured({ width: node.clientWidth })))), (ro) => Effect.sync(() => ro.disconnect()));
    ro.observe(node);
  })));

// Crosshair: highlight the hovered cell's row and column with one stylesheet, so hovering re-renders nothing.
const Crosshair = Mount.make("Crosshair", { args: {} }, (node: HTMLElement) =>
  Effect.acquireRelease(Effect.sync(() => {
    const style = node.ownerDocument.head.appendChild(node.ownerDocument.createElement("style"));
    const over = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target.closest<HTMLElement>("td, th.lab, th.num, th.col") : null;
      if (!t) return;
      const { i, j } = t.dataset;
      style.textContent = (i != null ? `.dsm-t tr:has(> [data-i="${i}"]) > * { background-color: var(--muted); } .dsm-t th[data-i="${i}"] { color: var(--foreground); font-weight: 500; }` : "") + (j != null ? `.dsm-t [data-j="${j}"]:not(.on) { background-color: var(--muted); } .dsm-t th[data-j="${j}"] { color: var(--foreground); font-weight: 600; }` : "");
    };
    const leave = () => { style.textContent = ""; };
    node.addEventListener("pointerover", over);
    node.addEventListener("pointerleave", leave);
    return () => { node.removeEventListener("pointerover", over); node.removeEventListener("pointerleave", leave); style.remove(); };
  }), (stop) => Effect.sync(stop)).pipe(Effect.as(Component.noop)));

const Cell = Html.ref("MatrixCell", "td");
const fmt = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));
const exploreUses = (thing: string) => `explore.html?q=uses&thing=${encodeURIComponent(thing)}`;

// Shortest unique tail of each path ("apps/api/src/billing" -> "billing", or "api/billing" when needed).
const shortLabels = (level: string, rows: MatrixData["rows"]) => {
  if (level === "unit") return rows.map((r) => r.label);
  const segs = rows.map((r) => r.label.split(/[/.]/).filter((s) => s !== "src"));
  const tail = (s: string[], k: number) => s.slice(-k).join("/");
  return segs.map((s, i) => {
    for (let k = 1; k <= s.length; k++) if (segs.every((o, j) => j === i || tail(o, k) !== tail(s, k))) return tail(s, k);
    return rows[i].label;
  });
};

/** The dependency structure matrix: rows and columns ordered by layer, value references as shade, type-only ones as a corner, upward cells outlined and cycles as tinted squares. A cell opens the `why` answer for its pair. */
export const Matrix = ({ data, ix, cite }: ExploreFacts) => {
  const groupOf = (level: string, r: MatrixData["rows"][number]) => {
    if (level === "component") return r.key.split(".")[0];
    if (level === "unit") { const n = ix.nodes.get(r.key); return n?.kind === "External" ? "(external)" : (ix.files[n?.file ?? ""]?.module ?? "").split("/").slice(0, 2).join("/"); }
    return r.key.split("/").slice(0, 2).join("/");
  };
  const start = new URLSearchParams(location.search);

  return Html.component({
    name: "Matrix",
    model: Schema.Struct({ level: Schema.String, tests: Schema.Boolean, sel: Schema.NullOr(Pair), width: Schema.Number }),
    message: Message,
  }).make({
    init: () => ({ level: data.levels.includes(start.get("level") ?? "") ? start.get("level")! : "module", tests: start.get("tests") === "1", sel: null, width: 0 }),
    update: {
      ChoseLevel: ($, { level }) => $.evolve({ level, sel: null }).run(SyncUrl.make({ level, tests: $.model.tests })),
      ToggledTests: ($, { on }) => $.evolve({ tests: on }).run(SyncUrl.make({ level: $.model.level, tests: on })),
      Opened: ($, { i, j }) => (i === j ? $.evolve({ sel: null }) : $.evolve({ sel: { i, j } }).run(HtmlCommand.scrollIntoView(Cell.at(`${i}-${j}`), () => Component.noop, { block: "nearest", inline: "nearest" }))),
      Closed: ($) => $.evolve({ sel: null }),
      Measured: ($, { width }) => $.evolve({ width }),
    },
    subscriptions: ({ model }) => [
      model.sel !== null && HtmlSubscription.onDocument("keydown", ({ key }) => (key === "Escape" && !document.getElementById("pop") ? Message.Closed() : undefined), { capture: true }),
    ],
    view: (h, { level, tests, sel, width }) => {
      const m = matrix(ix, { level, tests });
      const n = m.rows.length;
      const short = shortLabels(level, m.rows);
      const groups = [...new Set(m.rows.map((r) => groupOf(level, r)))];
      const at = new Map(m.cells.map((c) => [c.i * n + c.j, c]));
      const max = Math.max(1, ...m.cells.map((c) => c.value));
      // Fit the matrix to the page: 16 to 30 px cells, scrolling past that.
      const cs = Math.max(16, Math.min(30, Math.floor((width - 230) / Math.max(n, 1))));
      const open = (i: number, j: number) => Message.Opened({ i, j });

      const head = h.tr.children(
        h.th.class("corner").attr("colspan", "2").children(h.span("uses →")),
        ...m.rows.map((r, j) => h.th.class("col").attrs({ "data-j": String(j), title: r.label }).children(String(j + 1))),
      );
      const body = m.rows.map((r, i) => {
        const g = (groups.indexOf(groupOf(level, r)) % 10) + 1;
        const tds = m.rows.map((col, j) => {
          const c = at.get(i * n + j);
          const block = r.cycle != null && col.cycle === r.cycle;
          const cls = [i === j ? "diag" : "", block ? "blk" : "", c ? "on" : "", c?.up && !c.cycle ? "up" : "", c?.up && c.cycle ? "cup" : "", c && !c.value ? "tonly" : "", c?.type ? "hast" : "", sel?.i === i && sel.j === j ? "sel" : ""].filter(Boolean).join(" ");
          const td = h.td.class(cls).attrs({ "data-i": String(i), "data-j": String(j) });
          if (!c) return td;
          const a = c.value ? (0.18 + (0.82 * Math.log1p(c.value)) / Math.log1p(max)).toFixed(2) : "0";
          const tip = `${r.label} → ${col.label}: ${c.value} value, ${c.type} type-only references${c.up && !c.cycle ? " (upward: breaks the layering)" : c.cycle ? " (inside a cycle)" : ""}`;
          return td.ref(Cell.at(`${i}-${j}`)).attrs({ style: `--a:${a}`, tabindex: "0", title: tip })
            .on("click", open(i, j))
            .on("keydown", ({ key }) => (key === "Enter" || key === " " ? open(i, j) : undefined), { preventDefault: true })
            .children(c.value ? fmt(c.value) : fmt(c.type));
        });
        return h.tr.children(
          h.th.class("lab").attrs({ "data-i": String(i), style: `--g:var(--series-${g})` }).children(h.a.attrs({ href: exploreUses(r.thing), title: `${r.label}${r.cycle != null ? ` (cycle ${r.cycle + 1})` : ""}` }).children(short[i])),
          h.th.class(`num${r.cycle != null ? " cyc" : ""}`).attr("data-i", String(i)).children(String(i + 1)),
          ...tds,
        );
      });

      const inCycles = m.cycles.reduce((s, c) => s + c.length, 0);
      const up = m.cells.filter((c) => c.up && !c.cycle).sort((a, b) => b.value - a.value || b.type - a.type);
      const stats = h.p.class("dsm-stats").children(
        h.span.children(`${n} ${LEVELS[level].label.toLowerCase()} · ${m.cells.length} dependencies · `, h.b(String(up.length)), " upward · ", h.b(String(m.cycles.length)), ` cycle${m.cycles.length === 1 ? "" : "s"}${inCycles ? ` covering ${inCycles} rows` : ""}`),
        up.length ? h.span.class("dsm-list").children("Upward: ", ...up.slice(0, 12).map((c) =>
          h.button.class("qx-chip").on("click", open(c.i, c.j)).children(`${short[c.i]} → ${short[c.j]} `, h.span.class("n").children(c.value ? String(c.value) : `${c.type} type`))),
        up.length > 12 ? h.span.class("ui-muted").children(` +${up.length - 12} more`) : "") : "",
        m.cycles.length ? h.span.class("dsm-list").children("Cycles: ", ...m.cycles.map((c, k) =>
          h.span.class("qx-chip static").attr("title", c.map((i) => m.rows[i].label).join(" ⇄ ")).children(`${k + 1}: ${c.length} rows, ${short[c[0]]} … ${short[c[c.length - 1]]}`))) : "",
      );

      const sheet = () => {
        if (!sel || sel.i >= n || sel.j >= n) return "";
        const a = m.rows[sel.i], b = m.rows[sel.j];
        const c = at.get(sel.i * n + sel.j), back = at.get(sel.j * n + sel.i);
        const note = !c ? "No references." : c.cycle ? `Inside cycle ${a.cycle! + 1}: these rows reach each other through value references.` : c.up ? "Upward: the row sits below the column in the layering, so this dependency breaks it." : "Downward: this follows the layering.";
        const answer = ask(ix, "why", { thing: a.thing, to: b.thing }, { tests });
        return h.aside.class("dsm-sheet").children(
          h.header.children(h.b(`${a.label} → ${b.label}`), h.button.class("ui-btn outline sm").on("click", Message.Closed()).children("Close")),
          h.div.class("qa").key(`${sel.i}-${sel.j}`).onMount(FillEvidence({ answer: `${level}:${sel.i}-${sel.j}:${tests}` })).children(
            h.p.class("dsm-note").children(
              note,
              back ? " " : "",
              back ? h.button.class("linkish").on("click", open(sel.j, sel.i)).children(`Reverse: ${back.value} value, ${back.type} type-only`) : "",
              " ",
              h.a.attr("href", `explore.html?q=why&thing=${encodeURIComponent(a.thing)}&to=${encodeURIComponent(b.thing)}${tests ? "&tests=1" : ""}`).children("Open in Explore"),
            ),
            ...AnswerView(h, ix, answer, { cite, href: exploreUses }),
          ),
        );
      };

      return h.div.children(
        h.div.class("dsm-bar").children(
          h.div.class("dsm-levels").attrs({ role: "radiogroup", "aria-label": "Level" }).children(...data.levels.map((l) =>
            h.button.class("ui-btn outline sm").attrs({ type: "button", role: "radio", "aria-checked": String(l === level) }).on("click", Message.ChoseLevel({ level: l })).children(LEVELS[l].label))),
          h.label.children(h.input.attrs({ type: "checkbox" }).checked(tests).on("change", ({ checked }) => Message.ToggledTests({ on: checked })), " include tests"),
          h.span.class("dsm-legend").children(h.span.class("sw v"), "value references ", h.span.class("sw t"), "type-only ", h.span.class("sw up"), "upward ", h.span.class("sw cy"), "cycle"),
        ),
        stats,
        h.div.class("dsm-scroll").onMount(MeasureWidth({})).children(
          h.div.class(`dsm${cs < 21 ? " tight" : ""}`).attrs({ id: "dsm", style: `--cs:${cs}px` }).onMount(Crosshair({})).children(
            h.table.class("dsm-t").children(h.thead.children(head), h.tbody.children(...body)),
          ),
        ),
        sheet(),
      );
    },
  });
};
