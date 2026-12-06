import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const opt = Schema.optionalKey;
const Strings = Schema.Array(Schema.String);
const Num = Schema.Number;
const Str = Schema.String;
import { EdgeKind, EvidenceRow } from "../../facts/schema.ts";
import { type Atlas, readDecoded, exists, readText } from "../../core/io.ts";
import { decodeJSON, orEmpty, none } from "../../core/decode.ts";
const Span = Schema.Tuple([Num, Num]);
const CompEdge = Schema.Struct({ from: Str, to: Str, file: Str, line: Num, detail: Str, count: Num });
const CHANGES = ["added", "edited", "removed"] as const;
const Changed = Schema.Literals(CHANGES);
export type Changed = typeof Changed.Type;
const Shown = Schema.Literals([...CHANGES, "unchanged"]);
export type Shown = typeof Shown.Type;
export const OUTSIDE = "(no component)";
const Placed = { id: Str, parent: Str, change: Shown, name: Str, file: Str, start: Num, end: Num };
const DiagramNode = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("component"), id: Str, change: Shown, hidden: Num }),
  Schema.Struct({ kind: Schema.Literal("declaration"), ...Placed }),
  Schema.Struct({ kind: Schema.Literal("file"), ...Placed, names: Strings }),
  Schema.Struct({ kind: Schema.Literal("partner"), id: Str, parent: Schema.NullOr(Str), with: Schema.Array(Schema.Struct({ node: Str, changed: Str, degree: Num, imports: Schema.Boolean })) }),
]);
export type DiagramNode = typeof DiagramNode.Type;
const EdgeRisk = Schema.Union([Schema.Struct({ kind: Schema.Literals(["undeclared", "cycle"]) }), Schema.Struct({ kind: Schema.Literal("rule"), rule: Str })]);
export type EdgeRisk = typeof EdgeRisk.Type;
const DiagramEdge = Schema.Struct({ from: Str, to: Str, change: Schema.Literals(["added", "removed", "unchanged"]), file: Str, line: Num, count: Num, risks: Schema.Array(EdgeRisk) });
export type DiagramEdge = typeof DiagramEdge.Type;
const BlastNode = Schema.Union([
  Schema.Struct({ role: Schema.Literal("changed"), id: Str, name: Str, change: Changed, file: Str, line: Num }),
  Schema.Struct({ role: Schema.Literal("between"), id: Str, names: Strings, file: Str, line: Num }),
  Schema.Struct({ role: Schema.Literal("root"), id: Str, kind: Str, label: Str, file: Str, line: Num }),
]);
export type BlastNode = typeof BlastNode.Type;
export const Change = Schema.Struct({
  id: Str, base: Str, head: Str, title: Str, headline: Str, date: Str, commits: Num,
  files: Schema.Array(Schema.Struct({ path: Str, from: opt(Str), change: Changed, added: Num, removed: Num, binary: Schema.Boolean, hunks: Schema.Array(Schema.Struct({ old: Span, new: Span })) })),
  decls: Schema.Array(Schema.Struct({ id: Str, file: Str, name: Str, kind: Str, change: Changed, start: Num, end: Num, headFile: opt(Str) })),
  components: Schema.Array(Schema.Struct({ id: Str, files: Num, added: Num, removed: Num, change: Changed })),
  diagram: Schema.Struct({ nodes: Schema.Array(DiagramNode), edges: Schema.Array(DiagramEdge) }),
  edgesAdded: Schema.Array(CompEdge), edgesRemoved: Schema.Array(CompEdge),
  blast: Schema.Struct({
    files: Num,
    roots: Schema.Array(Schema.Struct({ kind: Str, label: Str, file: Str, line: Num, steps: Num })),
    tree: Schema.Struct({ nodes: Schema.Array(BlastNode), edges: Schema.Array(Schema.Struct({ from: Str, to: Str, kind: EdgeKind, file: Str, line: Num })) }),
  }),
  risks: Schema.Struct({
    newCycles: Schema.Array(Strings),
    rulesBroken: Schema.NullOr(Schema.Array(Schema.Struct({ rule: Str, statement: Str, what: Str, evidence: Schema.Array(EvidenceRow) }))),
    divergences: Schema.NullOr(Schema.Array(Schema.Struct({ from: Str, to: Str, evidence: Schema.Array(Schema.Struct({ file: Str, line: Num, detail: Str })) }))),
    missingPartners: Schema.Array(Schema.Struct({ changed: Str, partner: Str, degree: Num, shared: Num, imports: Schema.Boolean })),
    staleClaims: Schema.NullOr(Schema.Array(Schema.Struct({ id: Str, page: Str, claim: Str }))),
  }),
  review: Schema.Array(Schema.Struct({ component: Str, files: Strings })),
});
export type Change = typeof Change.Type;
export const readChange = (atlas: Atlas, id: string) => readDecoded(Change, atlas.facts("changes", `${id}.json`), "rerun `atlas diff`");
export const loadChangeNarration = (atlas: Atlas, id: string) => {
  const f = atlas.content("changes", `${id}.json`);
  return Effect.flatMap(exists(f), (has) => has ? Effect.map(readText(f), (raw) => decodeJSON(ChangeNarration, raw)) : Effect.succeed({ problems: [] }));
};
export const ChangeNarration = Schema.Struct({
  intent: orEmpty,
  chapters: none(Schema.Struct({ title: Schema.String, text: orEmpty, files: none(Schema.String), nodes: none(Schema.String) })),
  callouts: none(Schema.Struct({ text: Schema.String })),
});
export type ChangeNarration = typeof ChangeNarration.Type;
