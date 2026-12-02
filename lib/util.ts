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
    bind: opt(Schema.Array(Schema.Struct({ element: Schema.String, imports: Strings }))),
    drift: opt(Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, why: Schema.String }))),
    undocumented: opt(Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String }))),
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

const reEsc = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
export function globBody(g: string, star = "[^/]*") {
  let s = "";
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith("**/", i)) { s += "(?:.*/)?"; i += 2; }
    else if (g.startsWith("**", i)) { s += ".*"; i += 1; }
    else if (g[i] === "*") s += star;
    else if (g[i] === "?") s += "[^/]";
    else s += reEsc(g[i]);
  }
  return s;
}
export const globRe = (g: string, star?: string) => (/[*?]/.test(g) ? new RegExp(`^${globBody(g, star)}$`) : new RegExp(`^${reEsc(g.replace(/\/$/, ""))}(?:/.*)?$`));

export const CITE_RE = /⟦([^⟧#]+)#L(\d+)(?:-L(\d+))?⟧|commit:([0-9a-f]{7,40})\b/g;

export const GRAPH_BUDGET = { nodes: 12, edgesPerNode: 2 };
const limit = (nodes: number) => `${GRAPH_BUDGET.nodes} nodes and ${GRAPH_BUDGET.edgesPerNode} edges per node, ${GRAPH_BUDGET.edgesPerNode * nodes} for ${plural(nodes, "node")}`;
export const describeSize = (nodes: number, edges: number) => `${plural(nodes, "node")} and ${plural(edges, "edge")}, at most ${limit(nodes)}`;
export const overBudget = (nodes: number, edges: number) =>
  nodes <= GRAPH_BUDGET.nodes && edges <= GRAPH_BUDGET.edgesPerNode * nodes ? null : `${plural(nodes, "node")} and ${plural(edges, "edge")}; keep it to ${limit(nodes)}`;

export const pluralWord = (n: number, word: string, many = word + "s") => (n === 1 ? word : many);
export const plural = (n: number, word: string, many?: string) => `${n} ${pluralWord(n, word, many)}`;
export const sample = (xs: readonly unknown[], n: number) => {
  const shown = xs.length > n ? [...xs.slice(0, n), `${xs.length - n} more`] : xs;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown.join("");
};
export const q = (s: unknown) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
export const citedRange = (m: readonly (string | null | undefined)[]) => ({ path: m[1]!.trim(), start: +m[2]!, end: +(m[3] ?? m[2]!) });
export const citation = (p: string, a: number, b = a) => (a === b ? `⟦${p}#L${a}⟧` : `⟦${p}#L${a}-L${b}⟧`);
