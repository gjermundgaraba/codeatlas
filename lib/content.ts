import path from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { marked, type Token, type Tokens } from "marked";
import { exists, listFiles, readText, type Atlas } from "./io.ts";
import { AtlasError, CITE_RE, decodeJSON, decodeJSONL, overBudget } from "./util.ts";

export const VERDICTS = ["confirmed", "partial", "wrong", "unsupported"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const LineEvidence = Schema.Struct({ path: Schema.String, start: Schema.Number, end: Schema.Number, ok: Schema.Boolean, sha256: Schema.optionalKey(Schema.String), error: Schema.optionalKey(Schema.String) });
export type LineEvidence = typeof LineEvidence.Type;
const Evidence = Schema.Union([LineEvidence, Schema.Struct({ commit: Schema.String, ok: Schema.Boolean })]);
export type Evidence = typeof Evidence.Type;
const Claim = Schema.Struct({
  id: Schema.String, key: Schema.String, kind: Schema.Literals(["page", "rules", "walkthrough", "view", "model"]), page: Schema.String,
  line: Schema.optionalKey(Schema.Number), claim: Schema.String, evidence: Schema.Array(Evidence),
});
export type Claim = typeof Claim.Type;
const ClaimRow = Schema.Struct({ ...Claim.fields, head: Schema.String });
export const loadClaims = (atlas: Atlas) => Effect.gen(function* () {
  const file = atlas.build("claims.jsonl");
  if (!(yield* exists(file))) return [];
  const rows = decodeJSONL(ClaimRow, yield* readText(file));
  const bad = rows.find((r) => r.problems.length);
  if (bad) return yield* new AtlasError({ message: `build/claims.jsonl:${bad.line}: ${bad.problems.join("; ")}; rerun \`atlas check\`` });
  return rows.flatMap((r) => (r.value ? [r.value] : []));
});
export interface Problem { file: string; text: string; pending?: true }
export interface Audit { page: string; claim: string; verdict: Verdict; note: string; by: string; fixed?: boolean }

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

const VerdictRow = Schema.Struct({ id: Schema.String, key: Schema.String, text: Schema.String, verdict: Schema.Literals(VERDICTS), note: Schema.String, by: Schema.String, supersedes: Schema.optionalKey(Schema.String) });
const FixRow = Schema.Struct({ key: Schema.String, fixed: Schema.Literal(true) });
const decodeRows = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, files: string[]) =>
  Effect.map(Effect.forEach(files, (f) => Effect.map(readText(f), (raw) => decodeJSONL(schema, raw).map((r) => ({ file: path.basename(f), ...r })))), (rows) => rows.flat());
export const loadAudits = (atlas: Atlas) => Effect.gen(function* () {
  const files = yield* listFiles(atlas.content("audits"), ".jsonl");
  const fixes = atlas.content("audits", "fixes.jsonl");
  return { verdicts: yield* decodeRows(VerdictRow, files.filter((f) => f !== fixes)), fixes: yield* decodeRows(FixRow, files.filter((f) => f === fixes)) };
});

const EVIDENCE_RE = /^(.+?)#L(\d+)(?:-L(\d+))?$/;
const DiagramEvidence = Schema.String.check(Schema.isPattern(EVIDENCE_RE, { message: "evidence must be path#La-Lb" }));
export const DiagramFile = Schema.Struct({
  title: Schema.String,
  kind: Schema.optionalKey(Schema.Never.annotate({ message: "drop kind: every view is drawn as a flow; write a sequence as a walkthrough in content/walkthroughs/ and embed it with walkthrough:<id>" })),
  caption: Schema.optionalKey(Schema.String),
  nodes: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, sub: Schema.optionalKey(Schema.String), evidence: Schema.optionalKey(DiagramEvidence), highlight: Schema.optionalKey(Schema.Boolean) })),
  edges: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, label: Schema.String, evidence: DiagramEvidence, highlight: Schema.optionalKey(Schema.Boolean), dashed: Schema.optionalKey(Schema.Boolean) })),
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
  let sentence = 0;
  return groups.map((g, i) => {
    const prev = groups[i - 1];
    if (prev && (/[.!?]\s*$/.test(line.slice(prev.textStart, prev.index)) || /[.!?](\s|$)|\|/.test(line.slice(g.textStart, g.index)))) sentence++;
    return { ...g, sentence, claim: line.slice(g.textStart, g.index).replace(CITE_RE, "").replace(/^[\s|*\->#\d.]+/, "").replace(/\s+/g, " ").trim() };
  });
}

const FACTS_RE = /\(facts:[^)]*\)/g;

const embedOnly = (t: Token | undefined) => (t?.type === "paragraph" || t?.type === "text") && !t.raw.replace(EMBED_RE, "").trim();
const EMBED_AT_END_RE = new RegExp(`:\\s*${EMBED_RE.source}\\s*$`);

function uncitedEnding(text: string, beforeEmbed: boolean) {
  if (/\bUNVERIFIED:/.test(text)) return null;
  const citedThrough = Math.max(0, ...[...text.matchAll(CITE_RE), ...text.matchAll(FACTS_RE)].map((m) => m.index + m[0].length));
  const rest = text.slice(citedThrough);
  const introducesEmbed = beforeEmbed || EMBED_AT_END_RE.test(rest);
  const tail = rest.replace(EMBED_RE, "").replace(/\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)|<[^>]*>/g, "").replace(/^[\s.,;:)]+/, "").trim();
  return /[\p{L}\p{N}]/u.test(tail) && !tail.endsWith("?") && !(introducesEmbed && tail.endsWith(":")) ? tail : null;
}

const lineCount = (raw: string) => raw.replace(/\n+$/, "").split("\n").length;
export function uncitedEndings(markdown: string) {
  const out: { line: number; text: string }[] = [];
  const judge = (line: number, text: string, beforeEmbed = false) => { const tail = uncitedEnding(text, beforeEmbed); if (tail) out.push({ line, text: tail }); };
  const walk = (tokens: readonly Token[], line: number, after: Token | undefined) => {
    for (const [i, t] of tokens.entries()) {
      const next = tokens.slice(i + 1).find((x) => x.type !== "space") ?? after;
      if (t.type === "paragraph" || t.type === "text") judge(line + lineCount(t.raw) - 1, t.raw, embedOnly(next));
      else if (t.type === "list") walk((t as Tokens.List).items, line, next);
      else if (t.type === "list_item" || t.type === "blockquote") walk((t as Tokens.ListItem | Tokens.Blockquote).tokens, line, next);
      else if (t.type === "table") (t as Tokens.Table).rows.forEach((row, i) => judge(line + 2 + i, row.map((c) => c.text).join(" | ")));
      line += t.raw.split("\n").length - 1;
    }
  };
  walk(marked.lexer(markdown), 1, undefined);
  return out;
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
