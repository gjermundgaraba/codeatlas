// Content conventions. Everything an agent writes lives under <atlas>/content and is plain text:
//
//   content/pages/<slug>.md         Markdown with a small frontmatter block (see parsePage). Subfolders
//                                   become slug prefixes: pages/wiki/billing.md -> slug "wiki/billing".
//   content/walkthroughs/<id>.json  One flow trace (schema in templates/walkthrough.example.json).
//   content/model/*.c4              LikeC4 model; components.generated.c4 is written by `atlas analyze`.
//   content/audits/<name>.jsonl     Verifier verdicts: {id, key, verdict, note, fixed?}.
//   content/views/<name>.json       Checked diagram (see parseDiagram); embedded with ![](view:name), drawn inline.
//   content/views/<name>.html       Free-form visual (chart, mockup) in an iframe; nothing in it is checked.
//   content/agent-files/**          Drafted agent context files (AGENTS.md, nested files, skills) mirroring
//                                   their target paths; the site diffs them against the target repo.
//   content/evals/<name>.json       Eval tables: {title, columns, rows, notes}.
import path from "node:path";
import * as Effect from "effect/Effect";
import { listFiles, readText, type Atlas } from "./io.ts";
import { CITE_RE, overBudget } from "./util.ts";

export const VERDICTS = ["confirmed", "partial", "wrong", "unsupported"];
export type Evidence =
  | { path: string; start: number; end: number; ok: boolean; sha256?: string; error?: string }
  | { commit: string; ok: boolean; path?: undefined };
export interface Claim {
  id: string; key: string; kind: "page" | "walkthrough" | "view" | "model"; page: string; line?: number; claim: string;
  evidence: Evidence[]; source?: string; evidenceText?: string; head?: string;
  audit?: { verdict: string; note?: string; by: string; fixed?: boolean };
}

const KINDS = ["overview", "guide", "wiki", "flow", "decision", "eval", "agents", "note"];

export type PageMeta = Record<string, any>;
export type Page = ReturnType<typeof parsePage>;
export const loadPages = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("pages"), ".md"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => parsePage(path.relative(atlas.content("pages"), f), raw))));
export const loadDiagrams = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("views"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => parseDiagram(path.basename(f, ".json"), raw))));

export function parsePage(rel: string, raw: string) {
  const slug = rel.replace(/\\/g, "/").replace(/\.md$/, "");
  const meta: PageMeta = {};
  let body = raw, bodyOffset = 0;
  const fm = raw.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (!m) continue;
      let v: string | string[] | boolean | number = m[2].trim();
      if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      else if (/^(true|false)$/.test(v)) v = v === "true";
      else if (/^-?\d+(\.\d+)?$/.test(v)) v = +v;
      else v = v.replace(/^["']|["']$/g, "");
      meta[m[1]] = v;
    }
    body = raw.slice(fm[0].length);
    bodyOffset = fm[0].split("\n").length - 1;
  }
  const h1 = body.match(/^#\s+(.+)$/m)?.[1];
  const kind: string = KINDS.includes(meta.kind) ? meta.kind : slug.startsWith("wiki/") ? "wiki" : "guide";
  return { slug, meta, body, bodyOffset, kind, title: meta.title ?? h1 ?? slug, group: meta.group ?? defaultGroup(kind), order: meta.order ?? 100 };
}

export function markdownLines(text: string) {
  let fence = false;
  return text.split("\n").map((line) => {
    const delimiter = /^\s*```/.test(line);
    if (delimiter) fence = !fence;
    return { line, prose: !delimiter && !fence };
  });
}

/** Splits one Markdown line into claims: each claim is the text before a run of citations that are
 *  separated only by spaces, commas, semicolons or parentheses. Shared by `atlas check` and the site,
 *  so the claim ids (<slug>#<n>) the verifier audits are the ones the site badges. */
interface CitationGroup { textStart: number; index: number; end: number; items: RegExpExecArray[] }
export function citationGroups(line: string) {
  const groups: CitationGroup[] = [];
  let cur: CitationGroup | null = null, last = 0;
  for (const m of line.matchAll(CITE_RE)) {
    if (cur && !/^[\s,;)(]*$/.test(line.slice(cur.end, m.index))) { groups.push(cur); last = cur.end; cur = null; }
    if (!cur) cur = { textStart: last, index: m.index, end: 0, items: [] };
    cur.items.push(m);
    cur.end = m.index + m[0].length;
  }
  if (cur) groups.push(cur);
  return groups.map((g) => ({ ...g, claim: line.slice(g.textStart, g.index).replace(CITE_RE, "").replace(/^[\s|*\->#\d.]+/, "").replace(/\s+/g, " ").trim() }));
}

function defaultGroup(kind: string): string | undefined {
  return ({ overview: "Start", guide: "Guide", wiki: "Wiki", flow: "Flows", decision: "Decisions", eval: "Evaluation", agents: "For agents", note: "Notes" } as Record<string, string>)[kind];
}

/** A checked diagram, content/views/<name>.json:
 *    { "title": "<the one-sentence point>", "kind": "flow" | "sequence", "caption": "...",
 *      "nodes": [{ "id", "label", "sub"?, "evidence"?: "path#La-Lb", "highlight"? }],
 *      "edges": [{ "from", "to", "label", "evidence": "path#La-Lb", "highlight"?, "dashed"? }] }
 *  Every edge needs a label and evidence; `atlas check` verifies each evidence range like a citation.
 *  Sequence edges are messages in order; flow nodes are laid out in layers along the edges. */
export interface DiagramRef { where: string; path: string; start: number; end: number; text: string }
export function parseDiagram(name: string, raw: string): { name: string; spec?: any; errors: string[]; refs: DiagramRef[] } {
  const errors: string[] = [];
  let d;
  try { d = JSON.parse(raw); } catch (e) { return { name, errors: [`invalid JSON ${(e as Error).message}`], refs: [] }; }
  const nodes: any[] = Array.isArray(d.nodes) ? d.nodes : [], edges: any[] = Array.isArray(d.edges) ? d.edges : [];
  if (!d.title) errors.push("needs a title: the one sentence the diagram proves");
  if (!["flow", "sequence"].includes(d.kind ?? "flow")) errors.push(`kind must be flow or sequence, not ${d.kind}`);
  const ids = new Set();
  for (const n of nodes) { if (!n.id || !n.label) errors.push(`node ${JSON.stringify(n.id ?? n)} needs an id and a label`); if (ids.has(n.id)) errors.push(`node ${n.id} is listed twice`); ids.add(n.id); }
  if (!edges.length) errors.push("has no edges; a diagram without arrows is a list");
  const over = overBudget(d.kind ?? "flow", nodes.length, edges.length);
  if (over) errors.push(`${over}, or split it`);
  const refs: DiagramRef[] = [];
  const ref = (where: string, ev: unknown, text: string) => {
    const m = String(ev ?? "").match(/^(.+?)#L(\d+)(?:-L(\d+))?$/);
    if (!m) { errors.push(`${where}: evidence must be path#La-Lb, not ${JSON.stringify(ev ?? null)}`); return; }
    refs.push({ where, path: m[1], start: +m[2], end: +(m[3] ?? m[2]), text });
  };
  nodes.forEach((n) => { if (n.evidence) ref(`node ${n.id}`, n.evidence, `${n.label}${n.sub ? ` (${n.sub})` : ""}`); });
  edges.forEach((e, i) => {
    const where = `edge ${i + 1} ${e.from} -> ${e.to}`;
    for (const end of [e.from, e.to]) if (!ids.has(end)) errors.push(`${where}: ${end} is not a node`);
    if (!e.label) errors.push(`${where}: needs a label saying what it carries or does`);
    ref(where, e.evidence, `${ids.has(e.from) ? nodes.find((n) => n.id === e.from).label : e.from} ${e.label ?? "->"} ${ids.has(e.to) ? nodes.find((n) => n.id === e.to).label : e.to}`);
  });
  return { name, spec: { ...d, kind: d.kind ?? "flow", nodes, edges }, errors, refs };
}
