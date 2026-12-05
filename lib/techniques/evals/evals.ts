import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Atlas, listFiles, readText } from "../../core/io.ts";
import { decodeJSON, none } from "../../core/decode.ts";
export const loadEvals = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("evals"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...decodeJSON(EvalFile, raw) }))));
export const EvalFile = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  columns: Schema.optionalKey(Schema.Array(Schema.String)),
  rows: none(Schema.Union([Schema.Array(Schema.Unknown), Schema.Record(Schema.String, Schema.Unknown)])),
  notes: Schema.optionalKey(Schema.String),
});
export type EvalFile = typeof EvalFile.Type;
