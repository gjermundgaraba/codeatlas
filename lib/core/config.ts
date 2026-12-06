import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Schema from "effect/Schema";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const opt = Schema.optionalKey;
const Strings = Schema.Array(Schema.String);
const Container = Schema.Struct({ id: Schema.String, title: Schema.String, technology: opt(Schema.String), description: opt(Schema.String), paths: Strings });
export type Container = typeof Container.Type;
const ComponentRule = Schema.Struct({ container: Schema.String, id: Schema.String, title: Schema.String, technology: opt(Schema.String), description: opt(Schema.String), paths: Strings });
export type ComponentRule = typeof ComponentRule.Type;
export const AtlasConfig = Schema.Struct({
  name: Schema.String,
  target: Schema.String,
  repoUrl: Schema.String,
  scope: opt(Schema.Struct({ include: opt(Strings), exclude: opt(Strings) })),
  gitMonths: opt(Schema.Number),
  reader: opt(Schema.String),
  repoMapChars: opt(Schema.Number),
  units: opt(Schema.Struct({ entryCalls: opt(Schema.Array(Schema.Struct({ call: Schema.String, kind: opt(Schema.String) }))) })),
  model: opt(Schema.Struct({
    containers: opt(Schema.Array(Container)),
    components: opt(Schema.Array(ComponentRule)),
    componentsFrom: opt(Schema.Literals(["folders", "units"])),
    externals: opt(Schema.Record(Schema.String, Schema.Union([Schema.Literal(false), Schema.Struct({ element: opt(Schema.String), title: opt(Schema.String) })]))),
  })),
  reflexion: opt(Schema.Struct({
    bind: opt(Schema.Array(Schema.Struct({ element: Schema.String, imports: Strings }))),
    drift: opt(Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, why: Schema.String }))),
    undocumented: opt(Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String }))),
  })),
});
export type AtlasConfig = typeof AtlasConfig.Type;
export class AtlasError extends Schema.TaggedError<AtlasError>()("AtlasError", { message: Schema.String }) {}
