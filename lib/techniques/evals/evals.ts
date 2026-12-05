import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Atlas, listFiles, readText } from "../../core/io.ts";
import { decodeJSON, none } from "../../core/decode.ts";
import { esc } from "../../core/text.ts";
import type { CheckContext, SiteLoad, SitePart } from "../technique.ts";

const loadEvals = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("evals"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...decodeJSON(EvalFile, raw) }))));
const EvalFile = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  columns: Schema.optionalKey(Schema.Array(Schema.String)),
  rows: none(Schema.Union([Schema.Array(Schema.Unknown), Schema.Record(Schema.String, Schema.Unknown)])),
  notes: Schema.optionalKey(Schema.String),
});
type EvalFile = typeof EvalFile.Type;

export const checkEvals = (ctx: CheckContext) => Effect.gen(function* () {
  const files = yield* loadEvals(ctx.atlas);
  for (const e of files) for (const p of e.problems) ctx.problem(`eval/${e.id}`, `eval/${e.id}: ${p}`);
  const ids = new Set(files.map((e) => e.id));
  for (const e of ctx.embeds("eval")) if (!ids.has(e.arg)) ctx.problem(e.file, `${e.at}: eval:${e.arg} has no content/evals/${e.arg}.json`, true);
});

export const evalsSite = ({ atlas }: SiteLoad) => Effect.gen(function* () {
  const evals = Object.fromEntries((yield* loadEvals(atlas)).flatMap(({ id, value }) => (value ? [[id, value] as const] : [])));
  const any = Object.keys(evals).length > 0;
  return {
    nav: any ? [{ group: "Evaluation", href: "evals.html", title: "Evaluations", order: 50 }] : [],
    embeds: { eval: (_, { arg }) => evalTable(evals[arg], arg) },
    render: (r) => !any ? [] : [["evals.html", r.shell("evals.html", "Evaluations", `<article class="prose"><h1>Evaluations</h1>${Object.entries(evals).map(([k, e]) => `<h2>${esc(e.title ?? k)}</h2>${evalTable(e, k)}`).join("")}</article>`)]],
  } satisfies SitePart<"eval">;
});

function evalTable(e: EvalFile | undefined, name: string) {
  if (!e) return `<p class="marker">missing eval ${esc(name)}</p>`;
  const cols = e.columns ?? Object.keys(e.rows[0] ?? {});
  const cell = (r: EvalFile["rows"][number], i: number) => (Array.isArray(r) ? r[i] : (r as Readonly<Record<string, unknown>>)[cols[i]]) ?? "";
  return `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${e.rows.map((r) => `<tr>${cols.map((_, i) => `<td>${esc(cell(r, i))}</td>`).join("")}</tr>`).join("")}</tbody></table>${e.notes ? `<p class="ui-caption">${esc(e.notes)}</p>` : ""}`;
}
