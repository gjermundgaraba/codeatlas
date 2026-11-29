import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Answer, Index, Part, Row } from "./query-core.ts";

export type Evidence = { file: string; line?: number | undefined; end?: number | undefined; decl?: boolean };
export type Cite = (ev: Evidence) => Record<string, string>;

/** The lines a citation chip shows: a few around a reference, or a declaration's head, within a file of `loc` lines. */
export const citeSpan = ({ line = 1, end, decl }: Evidence, loc: number): [number, number] =>
  decl ? [line, Math.min(end ?? line, line + 40, loc)] : [Math.max(1, line - 3), Math.min(loc, line + 5)];

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** One answer as page content: the summary and its rows, with nodes linked through `href` and evidence as citation chips whose attributes `cite` gives. */
export const AnswerView = <M>(h: Html.H<M>, ix: Index, a: Answer, { cite, href }: { cite: Cite; href: (thing: string) => string }) => {
  const chip = (ev: Evidence, label?: string) => h.a.class("cite").attrs({ tabindex: "0", ...cite(ev) }).children(label ?? `${base(ev.file)}:${ev.line}`);
  if (a.error !== undefined) {
    return [h.div.class("qa-error").children(
      h.p(a.error.split("\n")[0]),
      a.choices.length ? h.ul.children(...a.choices.map((c) => h.li.children(h.a.attr("href", href(c)).children(c)))) : "",
    )];
  }
  const node = (p: Part, id: string): View.Input<M>[] => {
    const n = ix.nodes.get(id);
    if (!n) return [id];
    if (n.kind === "Entry") return [h.span.class("qa-entry").children(n.label), " ", chip({ file: n.file!, line: n.line })];
    const tag = n.service ? "service" : n.kind === "Layer" || n.layer ? "layer" : n.kind === "External" ? "external" : n.kind === "File" ? "" : String(n.kind ?? "").toLowerCase();
    const link = h.a.class("qa-node").attrs({ href: href(id), title: n.kind === "External" ? String(n.module) : `${n.file}:${n.line}` }).children(n.label);
    if (p.plain) return [link];
    const at = typeof p.at === "number" ? p.at : undefined;
    return [link, tag ? h.span.class("qa-kind").children(tag) : "", n.file ? " " : "", n.file ? chip({ file: n.file, line: at ?? n.line, end: n.end, decl: at === undefined }) : ""];
  };
  const part = (p: string | Part): View.Input<M>[] => {
    if (typeof p === "string") return [p];
    if (p.code != null) return [h.code(p.code.trim())];
    if (p.text && !p.ev) return [p.text];
    if (p.node) return node(p, p.node);
    if (p.thing) return [h.a.class("qa-thing").attr("href", href(p.thing)).children(p.label ?? "")];
    if (p.ev) return [p.ev.line ? chip(p.ev, p.label) : chip({ file: p.ev.file, line: 1 }, `import in ${base(p.ev.file)}`)];
    return [p.text ?? ""];
  };
  const li = (r: Row): Html.Element<M, never, Html.Events, HTMLLIElement, "li"> => h.li.attr("style", r.depth ? `--d:${r.depth}` : undefined).children(
    ...r.parts.flatMap(part),
    r.detail?.length ? h.details.children(h.summary(`${r.detail.length} declarations`), h.ul.children(...r.detail.map(li))) : "",
  );
  return [a.summary ? h.p.class("qa-sum").children(a.summary) : "", a.rows.length ? h.ul.class("qa-rows").children(...a.rows.map(li)) : ""];
};
