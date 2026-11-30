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

export const NAV_GROUPS: readonly { group: string; kind?: string }[] = [
  { group: "Start", kind: "overview" }, { group: "Changes" }, { group: "Guide", kind: "guide" }, { group: "Flows" }, { group: "Architecture" },
  { group: "Wiki", kind: "wiki" }, { group: "For agents", kind: "agents" }, { group: "Evaluation", kind: "eval" }, { group: "Notes", kind: "note" },
];

type PageMeta = Record<string, any>;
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
  const nav = NAV_GROUPS.find((g) => g.kind && g.kind === meta.kind) ?? NAV_GROUPS.find((g) => g.kind === (slug.startsWith("wiki/") ? "wiki" : "guide"))!;
  return { slug, meta, body, bodyOffset, kind: nav.kind!, title: meta.title ?? h1 ?? slug, group: meta.group ?? nav.group, order: meta.order ?? 100 };
}

export const CHARTS = ["hotspots", "coupling", "clusters", "modules"] as const;
export type Chart = (typeof CHARTS)[number];
export const EMBED_RE = /!\[([^\]]*)\]\((view|walkthrough|model|chart|eval|agentfile|query):([^)\s]+)\)/g;
export const pageEmbeds = (text: string) => markdownLines(text).flatMap(({ line, prose }, li) => prose ? [...line.matchAll(EMBED_RE)].map((m) => ({ caption: m[1], kind: m[2], arg: m[3], li })) : []);

export function markdownLines(text: string) {
  let fence = false;
  return text.split("\n").map((line) => {
    const delimiter = /^\s*```/.test(line);
    if (delimiter) fence = !fence;
    return { line, prose: !delimiter && !fence };
  });
}

interface CitationGroup { textStart: number; index: number; end: number; items: RegExpExecArray[] }
/** Splits one Markdown line into claims: each claim is the text before a run of citations that are
 *  separated only by spaces, commas, semicolons or parentheses. Shared by `atlas check` and the site,
 *  so the claim ids (<slug>#<n>) the verifier audits are the ones the site badges. */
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

export interface EvidenceRange { path: string; start: number; end: number }
export interface DiagramRef extends EvidenceRange { where: string; text: string }
export interface ParsedDiagram {
  title: string; kind: "flow" | "sequence"; caption?: string;
  nodes: { id: string; label: string; sub?: string; highlight?: boolean; ref?: EvidenceRange }[];
  edges: { from: string; to: string; label: string; highlight?: boolean; dashed?: boolean; ref?: EvidenceRange }[];
}
/** A checked diagram, content/views/<name>.json:
 *    { "title": "<the one-sentence point>", "kind": "flow" | "sequence", "caption": "...",
 *      "nodes": [{ "id", "label", "sub"?, "evidence"?: "path#La-Lb", "highlight"? }],
 *      "edges": [{ "from", "to", "label", "evidence": "path#La-Lb", "highlight"?, "dashed"? }] }
 *  Every edge needs a label and evidence; `atlas check` verifies each evidence range like a citation.
 *  Sequence edges are messages in order; flow nodes are laid out in layers along the edges. */
export function parseDiagram(name: string, raw: string): { name: string; spec?: ParsedDiagram; errors: string[]; refs: DiagramRef[] } {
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
    if (!m) { errors.push(`${where}: evidence must be path#La-Lb, not ${JSON.stringify(ev ?? null)}`); return undefined; }
    const r = { where, path: m[1], start: +m[2], end: +(m[3] ?? m[2]), text };
    refs.push(r);
    return r;
  };
  const refNodes = nodes.map((n) => ({ ...n, ref: n.evidence ? ref(`node ${n.id}`, n.evidence, `${n.label}${n.sub ? ` (${n.sub})` : ""}`) : undefined }));
  const refEdges = edges.map((e, i) => {
    const where = `edge ${i + 1} ${e.from} -> ${e.to}`;
    for (const end of [e.from, e.to]) if (!ids.has(end)) errors.push(`${where}: ${end} is not a node`);
    if (!e.label) errors.push(`${where}: needs a label saying what it carries or does`);
    return { ...e, ref: ref(where, e.evidence, `${ids.has(e.from) ? nodes.find((n) => n.id === e.from).label : e.from} ${e.label ?? "->"} ${ids.has(e.to) ? nodes.find((n) => n.id === e.to).label : e.to}`) };
  });
  return { name, spec: { ...d, kind: d.kind ?? "flow", nodes: refNodes, edges: refEdges }, errors, refs };
}
