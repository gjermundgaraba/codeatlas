import * as Schema from "effect/Schema";
import { orEmpty, none } from "../../core/decode.ts";
const WtNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: Schema.String,
  text: Schema.String,
  code: Schema.Array(Schema.Struct({ ref: Schema.String, gh: Schema.String, rows: Schema.Array(Schema.NullOr(Schema.Tuple([Schema.Number, Schema.String]))) })),
  boundary: Schema.optional(Schema.Struct({ kind: Schema.String, note: Schema.String })),
});
export type WtNode = typeof WtNode.Type;
export const WalkthroughSpec = Schema.Struct({
  title: Schema.String,
  sub: Schema.String,
  background: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  intuition: Schema.Array(Schema.String),
  omits: Schema.String,
  steps: Schema.Array(Schema.Struct({ ...WtNode.fields, out: Schema.String, branches: Schema.Array(WtNode) })),
  quiz: Schema.Array(Schema.Struct({ q: Schema.String, options: Schema.Array(Schema.String), answer: Schema.Number, why: Schema.String, node: Schema.String })),
});
export type WalkthroughSpec = typeof WalkthroughSpec.Type;
const scaffold = Schema.optionalKey(Schema.Unknown);
export const WalkthroughNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: orEmpty,
  code: Schema.NonEmptyArray(Schema.Struct({
    path: Schema.String,
    lines: Schema.Array(Schema.Tuple([Schema.Int, Schema.optionalKey(Schema.Int)])),
    expect: Schema.Array(Schema.String),
  })),
  text: Schema.String,
  boundary: Schema.optionalKey(Schema.Struct({ kind: Schema.String, note: Schema.String })),
  flow: scaffold,
});
export type WalkthroughNode = typeof WalkthroughNode.Type;
export const WalkthroughStep = Schema.Struct({ ...WalkthroughNode.fields, from: orEmpty, to: orEmpty, out: orEmpty, branches: none(WalkthroughNode) });
export const WalkthroughFile = Schema.Struct({
  label: Schema.optionalKey(Schema.String),
  navTitle: Schema.optionalKey(Schema.String),
  order: Schema.optionalKey(Schema.Number),
  title: Schema.String,
  sub: orEmpty,
  background: none(Schema.Tuple([Schema.String, Schema.String])),
  intuition: none(Schema.String),
  omits: orEmpty,
  steps: Schema.Array(WalkthroughStep),
  quiz: none(Schema.Struct({ q: Schema.String, options: Schema.Array(Schema.String), answer: Schema.Number, why: Schema.String, node: Schema.String })),
  flow: scaffold,
});
export const walkthroughLanes = (w: typeof WalkthroughFile.Type) => [...new Set(w.steps.flatMap((s) => [s.from, s.to]).filter(Boolean))];
export const pinsLines = (file: string, expect: string) => file.indexOf(expect) === file.lastIndexOf(expect);
