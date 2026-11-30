import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { exists, listFiles, readText, type Atlas } from "./io.ts";
import { CITE_RE, decodeJSON, overBudget } from "./util.ts";

export const VERDICTS = ["confirmed", "partial", "wrong", "unsupported"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Evidence =
  | { path: string; start: number; end: number; ok: boolean; sha256?: string; error?: string }
  | { commit: string; ok: boolean; path?: undefined };
export interface Claim {
  id: string; key: string; kind: "page" | "walkthrough" | "view" | "model"; page: string; line?: number; claim: string;
  evidence: Evidence[]; head?: string;
}
export interface Audit { page: string; claim?: string; verdict: Verdict; note?: string; by: string; fixed?: boolean }

export const auditTally = (audits: readonly Audit[]) => ({
  audited: audits.length,
  fixed: audits.filter((a) => a.fixed).length,
  verdicts: Object.fromEntries(VERDICTS.map((v) => [v, audits.filter((a) => a.verdict === v).length])) as Record<Verdict, number>,
});
export const describeAudits = (audits: readonly Audit[]) => {
  const t = auditTally(audits);
  return `${t.audited} audited (${VERDICTS.filter((v) => t.verdicts[v]).map((v) => `${t.verdicts[v]} ${v}`).join(", ")}${t.fixed ? `; ${t.fixed} fixed` : ""})`;
};

export const NAV_GROUPS = ["Start", "Changes", "Guide", "Flows", "Architecture", "Wiki", "For agents", "Evaluation", "Notes"];
const GROUP_OF_KIND = { guide: "Guide", wiki: "Wiki", note: "Notes" };

type PageMeta = Record<string, any>;
export type Page = ReturnType<typeof parsePage>;
export const loadPages = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("pages"), ".md"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => parsePage(path.relative(atlas.content("pages"), f), raw))));
export const loadWalkthroughs = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("walkthroughs"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...decodeJSON(WalkthroughFile, raw) }))));
export const loadChangeNarration = (atlas: Atlas, id: string) => {
  const f = atlas.content("changes", `${id}.json`);
  return Effect.flatMap(exists(f), (has) => has ? Effect.map(readText(f), (raw) => decodeJSON(ChangeNarration, raw)) : Effect.succeed({ problems: [] }));
};
export const loadEvals = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("evals"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...decodeJSON(EvalFile, raw) }))));
export const loadDiagrams = (atlas: Atlas) =>
  Effect.flatMap(listFiles(atlas.content("views"), ".json"), (files) =>
    Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => ({ id: path.basename(f, ".json"), ...parseDiagram(raw) }))));

const orEmpty = Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("")));
const scaffold = Schema.optionalKey(Schema.Unknown);
const none = <S extends Schema.Top>(item: S) => Schema.Array(item).pipe(Schema.withDecodingDefault(Effect.succeed([])));

export const WalkthroughNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  sub: orEmpty,
  path: Schema.String,
  lines: Schema.Array(Schema.Tuple([Schema.Number, Schema.optionalKey(Schema.Number)])),
  expect: Schema.Array(Schema.String),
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
  default: Schema.optionalKey(Schema.String),
  steps: Schema.Array(WalkthroughStep),
  quiz: none(Schema.Struct({ q: Schema.String, options: Schema.Array(Schema.String), answer: Schema.Number, why: Schema.String, node: Schema.String })),
  flow: scaffold,
});

export const ChangeNarration = Schema.Struct({
  intent: orEmpty,
  chapters: none(Schema.Struct({ title: Schema.String, text: orEmpty, files: none(Schema.String) })),
  callouts: none(Schema.Struct({ text: Schema.String })),
});
export type ChangeNarration = typeof ChangeNarration.Type;

export const EvalFile = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  columns: Schema.optionalKey(Schema.Array(Schema.String)),
  rows: none(Schema.Union([Schema.Array(Schema.Unknown), Schema.Record(Schema.String, Schema.Unknown)])),
  notes: Schema.optionalKey(Schema.String),
});
export type EvalFile = typeof EvalFile.Type;

const EVIDENCE_RE = /^(.+?)#L(\d+)(?:-L(\d+))?$/;
const Evidence = Schema.String.check(Schema.isPattern(EVIDENCE_RE, { message: "evidence must be path#La-Lb" }));
export const DiagramFile = Schema.Struct({
  title: Schema.String,
  kind: Schema.Literals(["flow", "sequence"]).pipe(Schema.withDecodingDefault(Effect.succeed("flow" as const))),
  caption: Schema.optionalKey(Schema.String),
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, sub: Schema.optionalKey(Schema.String), evidence: Schema.optionalKey(Evidence), highlight: Schema.optionalKey(Schema.Boolean) })),
  edges: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, label: Schema.String, evidence: Evidence, highlight: Schema.optionalKey(Schema.Boolean), dashed: Schema.optionalKey(Schema.Boolean) })),
});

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
  const kind: keyof typeof GROUP_OF_KIND = Object.hasOwn(GROUP_OF_KIND, meta.kind) ? meta.kind : slug.startsWith("wiki/") ? "wiki" : "guide";
  return { slug, meta, body, bodyOffset, kind, title: meta.title ?? h1 ?? slug, group: meta.group ?? GROUP_OF_KIND[kind], order: meta.order ?? 100 };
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

const FACTS_RE = /\(facts:[^)]*\)/g;
const TABLE_RULE_RE = /^\s*\|?\s*:?-{3,}/;
const CONTINUES_RE = /^(?!\s*(?:[-*+>|#]|\d+[.)]\s|```|!\[|<))\s*\S/;
/** The words a prose line of a cited page leaves after its last citation (or `(facts: …)`), which
 *  `citationGroups` gives to no claim; null for a heading, a table's header or rule, an UNVERIFIED: line, or a
 *  line the next line continues, since a wrapped sentence ends on its last line. */
export function uncitedText(line: string, next = "") {
  if (/^\s*#{1,6}\s/.test(line) || /\bUNVERIFIED:/.test(line) || TABLE_RULE_RE.test(line) || TABLE_RULE_RE.test(next) || CONTINUES_RE.test(next)) return null;
  const end = Math.max(0, ...[...line.matchAll(CITE_RE), ...line.matchAll(FACTS_RE)].map((m) => m.index + m[0].length));
  const tail = line.slice(end).replace(EMBED_RE, "").replace(/\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)|<[^>]*>/g, "").replace(/^\s*(?:[-*+>]|\d+[.)])\s+|^[\s.,;:)]+/, "").trim();
  return /[\p{L}\p{N}]/u.test(tail) ? tail : null;
}

export interface EvidenceRange { path: string; start: number; end: number }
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
  const over = overBudget(d.kind, d.nodes.length, d.edges.length);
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
