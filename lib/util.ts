import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import type { Cited } from "./facts.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
    strict: opt(Schema.Union([Schema.Boolean, Schema.Array(Schema.Literals(["divergence", "absence"]))])),
    bind: opt(Schema.Array(Schema.Struct({ element: Schema.String, imports: Strings }))),
    weak: opt(Schema.Literals(["warn", "allow"])),
  })),
});
export type AtlasConfig = typeof AtlasConfig.Type;
export type CitedMap = Record<string, Cited>;

export class AtlasError extends Schema.TaggedError<AtlasError>()("AtlasError", { message: Schema.String }) {}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();
export function decodeJSON<S extends Schema.ConstraintDecoder<unknown>>(schema: S, raw: string): { value?: S["Type"]; problems: string[] } {
  let json: unknown;
  try { json = JSON.parse(raw); } catch (e) { return { problems: [`invalid JSON ${(e as Error).message}`] }; }
  const r = Schema.decodeUnknownResult(schema)(json, { errors: "all", onExcessProperty: "error" });
  if (Result.isSuccess(r)) return { value: r.success, problems: [] };
  return { problems: formatIssue(r.failure.issue).issues.map((i) => `${i.message}${i.path?.length ? ` (${i.path.join(".")})` : ""}`) };
}
export const decodeJSONL = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, raw: string) =>
  raw.split("\n").flatMap((l, i) => (l.trim() ? [{ line: i + 1, ...decodeJSON(schema, l) }] : []));

export const hash16 = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c as "&"]);

export const CITE_RE = /⟦([^⟧#]+)#L(\d+)(?:-L(\d+))?⟧|commit:([0-9a-f]{7,40})\b/g;

export const GRAPH_BUDGET = { nodes: 12, edgesPerNode: 2 };
const STEP_BUDGET: Record<string, { nodes: number; steps: number }> = { sequence: { nodes: 8, steps: 30 } };
const budget = (kind: string, nodes: number) => {
  const s = STEP_BUDGET[kind];
  if (s) return { nodes: s.nodes, edges: s.steps, edge: "step", limit: `${s.nodes} nodes and ${s.steps} steps` };
  const edges = GRAPH_BUDGET.edgesPerNode * nodes;
  return { nodes: GRAPH_BUDGET.nodes, edges, edge: "edge", limit: `${GRAPH_BUDGET.nodes} nodes and ${GRAPH_BUDGET.edgesPerNode} edges per node, ${edges} for ${plural(nodes, "node")}` };
};
export const describeSize = (kind: string, nodes: number, edges: number) => `${plural(nodes, "node")} and ${plural(edges, budget(kind, nodes).edge)}, at most ${budget(kind, nodes).limit}`;
export function overBudget(kind: string, nodes: number, edges: number): string | null {
  const b = budget(kind, nodes);
  return nodes <= b.nodes && edges <= b.edges ? null : `${plural(nodes, "node")} and ${plural(edges, b.edge)}; keep it to ${b.limit}`;
}

export const pluralWord = (n: number, word: string, many = word + "s") => (n === 1 ? word : many);
export const plural = (n: number, word: string, many?: string) => `${n} ${pluralWord(n, word, many)}`;
export const sample = (xs: readonly unknown[], n: number) => `${xs.slice(0, n).join(", ")}${xs.length > n ? ", …" : ""}`;
export const q = (s: unknown) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
export const citedRange = (m: readonly (string | null | undefined)[]) => ({ path: m[1]!.trim(), start: +m[2]!, end: +(m[3] ?? m[2]!) });
export const citation = (p: string, a: number, b = a) => (a === b ? `⟦${p}#L${a}⟧` : `⟦${p}#L${a}-L${b}⟧`);
