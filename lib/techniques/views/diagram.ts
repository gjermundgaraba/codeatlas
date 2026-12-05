import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Atlas, listFiles, readText } from "../../core/io.ts";
import type { EvidenceRange } from "../../claims/claims.ts";
import { decodeJSON } from "../../core/decode.ts";
import { overBudget } from "../../core/budget.ts";
export const loadDiagrams = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("views"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...parseDiagram(raw) }))));

const EVIDENCE_RE = /^(.+?)#L(\d+)(?:-L(\d+))?$/;
const DiagramEvidence = Schema.String.check(Schema.isPattern(EVIDENCE_RE, { message: "evidence must be path#La-Lb" }));
export const DiagramFile = Schema.Struct({
  title: Schema.String,
  kind: Schema.optionalKey(Schema.Never.annotate({ message: "drop kind: every view is drawn as a flow; write a sequence as a walkthrough in content/walkthroughs/ and embed it with walkthrough:<id>" })),
  caption: Schema.optionalKey(Schema.String),
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, sub: Schema.optionalKey(Schema.String), evidence: Schema.optionalKey(DiagramEvidence), highlight: Schema.optionalKey(Schema.Boolean) })),
  edges: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, label: Schema.String, evidence: DiagramEvidence, highlight: Schema.optionalKey(Schema.Boolean), dashed: Schema.optionalKey(Schema.Boolean) })),
});

export interface DiagramRef extends EvidenceRange { where: string; text: string }
type DiagramFile = typeof DiagramFile.Type;
type WithRef<T> = Omit<T, "evidence"> & { ref?: EvidenceRange | undefined };
export type ParsedDiagram = Omit<DiagramFile, "nodes" | "edges"> & { nodes: WithRef<DiagramFile["nodes"][number]>[]; edges: WithRef<DiagramFile["edges"][number]>[] };
export function parseDiagram(raw: string): { value?: ParsedDiagram; problems: string[]; refs: DiagramRef[] } {
  const { value: d, problems } = decodeJSON(DiagramFile, raw);
  if (!d) return { problems, refs: [] };
  if (!d.title) problems.push("needs a title: the one sentence the diagram proves");
  const labels = new Map<string, string>();
  for (const n of d.nodes) {
    if (!n.id || !n.label) problems.push(`node ${JSON.stringify(n.id)} needs an id and a label`);
    if (labels.has(n.id)) problems.push(`node ${n.id} is listed twice`);
    labels.set(n.id, n.label);
  }
  if (!d.edges.length) problems.push("has no edges; a diagram without arrows is a list");
  const over = overBudget(d.nodes.length, d.edges.length);
  if (over) problems.push(`${over}, or split it`);
  const refs: DiagramRef[] = [];
  const ref = (where: string, ev: string, text: string) => {
    const m = ev.match(EVIDENCE_RE)!;
    const r = { where, path: m[1], start: +m[2], end: +(m[3] ?? m[2]), text };
    refs.push(r);
    return r;
  };
  const nodes = d.nodes.map(({ evidence, ...n }) => ({ ...n, ref: evidence ? ref(`node ${n.id}`, evidence, `${n.label}${n.sub ? ` (${n.sub})` : ""}`) : undefined }));
  const edges = d.edges.map(({ evidence, ...e }, i) => {
    const where = `edge ${i + 1} ${e.from} -> ${e.to}`;
    for (const end of [e.from, e.to]) if (!labels.has(end)) problems.push(`${where}: ${end} is not a node`);
    if (!e.label) problems.push(`${where}: needs a label saying what it carries or does`);
    return { ...e, ref: ref(where, evidence, `${labels.get(e.from) ?? e.from} ${e.label || "->"} ${labels.get(e.to) ?? e.to}`) };
  });
  return { value: { ...d, nodes, edges }, problems, refs };
}
