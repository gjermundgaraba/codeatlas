import * as Schema from "effect/Schema";

export const Cited = Schema.Struct({
  path: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
  lines: Schema.Array(Schema.String),
  cut: Schema.Number,
  gh: Schema.String,
  claims: Schema.Array(Schema.String),
  sha: Schema.String,
  hl: Schema.optional(Schema.Number),
});
export type Cited = typeof Cited.Type;

/** The cited lines behind every `a.cite[data-k]` chip on the page: the page's `#ev` island, plus what Explore adds for the answers it computes. */
export const evidence: Record<string, Cited> = {};

export const readIsland = <A>(schema: Schema.Decoder<A>, el: Element | null): A | undefined =>
  el?.textContent ? Schema.decodeUnknownSync(schema)(JSON.parse(el.textContent)) : undefined;
