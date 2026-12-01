import path from "node:path";
import { CITE_RE, plural, pluralWord, sample } from "./util.ts";
import { cycles, scc, shortestCycle } from "./digraph.ts";
import { EDGES, EDGE_RANK, declName, depEdges, packageEdges, typeOnly, type Edge, type EdgeKind, type Endpoint } from "./edges.ts";
import type { Facts } from "./load-facts.ts";
import { declOf, type EvidenceRow } from "./facts.ts";

interface Selector { raw: string; neg: boolean; kind: string; value: string; base: string; member: string | null; re: RegExp; exact: RegExp; memberRe: RegExp | null; at: string }
interface Side { pos: Selector[]; neg: Selector[]; all: Selector[] }
interface BlockLine { text: string; line: number }
interface Block { rule: boolean; lines: BlockLine[]; line: number }
interface RuleSection { id: string; line: number; block: Block | null; statement?: string; reason?: string; reasonLine?: number }
type ExceptMatch = { kind: "edge"; from: Side; to: Side } | { kind: "key"; from: RegExp; to: RegExp };
interface RuleError { at: string; message: string }
interface Compiled {
  type: string | null; edges: Set<EdgeKind> | null; edgesText?: string; level: string; tests: boolean; except: { exception: Exception; match: ExceptMatch }[]; errors: RuleError[];
  from?: Side; to?: Side; sets?: Side[]; scope?: Side;
}
export interface Violation { from: string; to: string; count: number; evidence: EvidenceRow[]; members?: string[]; cycle?: string[] }
export interface Exception { from: string; to: string; reason: string; at: string; excused: Violation[] }
export const violationLabel = (v: Violation) => (v.cycle ? `cycle ${v.cycle.join(" -> ")}` : `${v.from} -> ${v.to}`);
export interface RuleResult {
  id: string; line: number; statement: string; reason: string; block: string; type: string | null; checked: number; skippedTests: number;
  violations: Violation[]; exceptions: Exception[]; staleExceptions: Exception[]; errors: string[];
  edgesLabel?: string; status?: "invalid" | "violated" | "holds with exceptions" | "holds";
}
export type RulesResult = ReturnType<typeof runRules>;

const KINDS: readonly EdgeKind[] = ["import", "import-type", "package", "package-type", "ref", "ref-type", "needs", "wires", "provides"];
const GROUPS: Record<string, readonly EdgeKind[]> = {
  all: KINDS, runtime: KINDS.filter((k) => !typeOnly(k)), imports: ["import", "import-type", "package", "package-type"],
  refs: ["ref", "ref-type"], units: ["needs", "wires", "provides"], types: KINDS.filter(typeOnly),
};
const TYPES = ["forbid", "only", "independent", "acyclic"];
const SELECTORS = ["path", "module", "component", "unit", "external", "package"];
const MEMBER_SELECTORS = ["package", "unit"];
const CYCLE_EVIDENCE = 20;
const LEVELS = ["file", "module", "component", "package"];

const reEsc = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
function globBody(g: string, star = "[^/]*") {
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
const globRe = (g: string, star?: string) => (/[*?]/.test(g) ? new RegExp(`^${globBody(g, star)}$`) : new RegExp(`^${reEsc(g.replace(/\/$/, ""))}(?:/.*)?$`));
const exactRe = (g: string) => new RegExp(`^${globBody(g)}$`);
const selectorRe = (kind: string, value: string) => globRe(value, kind === "package" ? ".*" : undefined);

type ParsedRules = ReturnType<typeof parseRules>;
const position = (draft: boolean, line: number) => (!draft ? `rules.md:${line}` : line ? `--try option ${line}` : "--try");
export function parseRules(text: string) {
  const at = (line: number) => position(false, line);
  const rules: RuleSection[] = [], problems: string[] = [];
  let cur: RuleSection | null = null, fence: Block | null = null, para: { line: number; text: string[] } | null = null;
  const endPara = () => {
    if (para && cur) {
      const t = para.text.join(" ").trim();
      if (/^Reason:/i.test(t)) { if (cur.reason == null) { cur.reason = t.replace(/^Reason:\s*/i, ""); cur.reasonLine = para.line; } }
      else if (cur.statement == null) cur.statement = t;
    }
    para = null;
  };
  text.split("\n").forEach((line, i) => {
    const ln = i + 1;
    if (fence) {
      if (/^\s*```\s*$/.test(line)) {
        if (fence.rule && cur) { if (cur.block) problems.push(`${at(fence.line)}: ${cur.id}: more than one rule block`); else cur.block = fence; }
        fence = null;
      } else fence.lines.push({ text: line, line: ln });
      return;
    }
    const f = line.match(/^\s*```\s*(\S*)/);
    if (f) {
      endPara();
      fence = { rule: f[1] === "rule", lines: [], line: ln };
      if (fence.rule && !cur) problems.push(`${at(ln)}: rule block before the first "## <id>" heading`);
      return;
    }
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { endPara(); cur = { id: h[1], line: ln, block: null }; rules.push(cur); return; }
    if (!cur) return;
    if (!line.trim() || /^#/.test(line)) { endPara(); return; }
    (para ??= { line: ln, text: [] }).text.push(line.trim());
  });
  endPara();
  const seen = new Set();
  for (const r of rules) {
    const rule = `${at(r.line)}: ${r.id}`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(r.id)) problems.push(`${rule}: rule ids are kebab-case, such as web-not-server`);
    if (seen.has(r.id)) problems.push(`${rule}: duplicate rule id`);
    seen.add(r.id);
    if (!r.statement) problems.push(`${rule}: needs a plain-language statement below the heading`);
    if (!r.reason) problems.push(`${rule}: needs a "Reason:" paragraph with a citation`);
    else if (!new RegExp(CITE_RE.source).test(r.reason)) problems.push(`${at(r.reasonLine!)}: ${r.id}: the reason needs a ⟦path#La-Lb⟧ or commit:<sha> citation`);
    if (!r.block) problems.push(`${rule}: needs a \`\`\`rule block`);
  }
  return { rules, problems: problems as string[], source: text, draft: false };
}

function parseSelector(raw: string, at: string, errors: RuleError[]): Selector | null {
  let s = raw.trim(), neg = false;
  if (s.startsWith("!")) { neg = true; s = s.slice(1).trim(); }
  if (s === "*") return { raw: raw.trim(), neg, kind: "any", value: s, base: s, member: null, re: /^/, exact: /^/, memberRe: null, at };
  const parts = s.match(/^([a-z]+):(.+)$/) ?? [s, "path", s];
  if (!SELECTORS.includes(parts[1])) { errors.push({ at, message: `"${raw.trim()}" is not a selector; write ${SELECTORS.map((k) => k + ":").join(", ")}, a path or * for anything` }); return null; }
  const value = parts[2].trim(), [base, member = null] = value.split("#");
  if (member !== null && !MEMBER_SELECTORS.includes(parts[1])) { errors.push({ at, message: `"${raw.trim()}": # names a member only after ${MEMBER_SELECTORS.map((k) => k + ":").join(" or ")}` }); return null; }
  return { raw: raw.trim(), neg, kind: parts[1], value, base, member, re: selectorRe(parts[1], base), exact: exactRe(value), memberRe: member === null ? null : exactRe(member), at };
}
function parseSide(text: string, at: string, errors: RuleError[]): Side {
  const sels = text.split(",").map((x) => x.trim()).filter(Boolean).map((x) => parseSelector(x, at, errors)).filter((x): x is Selector => !!x);
  if (!sels.length) errors.push({ at, message: `empty side in "${text}"` });
  return { pos: sels.filter((s) => !s.neg), neg: sels.filter((s) => s.neg), all: sels };
}
const arrow = (v: string) => { const p = v.split(/\s*->\s*/); return p.length === 2 ? p : null; };

function compileRule(rule: RuleSection, at: (line: number) => string) {
  const c: Compiled = { type: null, edges: null, level: "file", tests: false, except: [], errors: [] };
  const err = (line: number, message: string) => c.errors.push({ at: at(line), message });
  const excepts: Exception[] = [];
  for (const { text, line } of rule.block?.lines ?? []) {
    if (!text.trim() || /^\s*#/.test(text)) continue;
    const m = text.trim().match(/^([a-z]+)\s*:\s*(.*)$/);
    if (!m) { err(line, `expected "key: value"`); continue; }
    const k = m[1], v = m[2];
    if (TYPES.includes(k)) {
      if (c.type) { err(line, `a block holds one rule; "${c.type}" is already set`); continue; }
      c.type = k;
      if (k === "forbid" || k === "only") {
        const p = arrow(v);
        if (!p) { err(line, `write ${k}: <A> -> <B>`); continue; }
        c.from = parseSide(p[0], at(line), c.errors);
        c.to = parseSide(p[1], at(line), c.errors);
      } else if (k === "independent") {
        c.sets = v.split(",").map((x) => parseSide(x, at(line), c.errors));
        if (c.sets.length < 2) err(line, "independent needs at least two selectors");
      } else c.scope = parseSide(v, at(line), c.errors);
    } else if (k === "edges") {
      const kinds = v.split(",").map((x) => x.trim()).filter(Boolean).flatMap((x) => GROUPS[x] ?? (KINDS.includes(x as EdgeKind) ? [x as EdgeKind] : (err(line, `unknown edge kind "${x}" (${[...Object.keys(GROUPS), ...KINDS].join(", ")})`), [])));
      c.edges = new Set(kinds);
      c.edgesText = v.trim();
    } else if (k === "level") {
      if (!LEVELS.includes(v.trim())) err(line, `level is one of ${LEVELS.join(", ")}`);
      c.level = v.trim();
    } else if (k === "tests") {
      if (!/^(include|exclude)$/.test(v.trim())) err(line, "tests is include or exclude");
      c.tests = v.trim() === "include";
    } else if (k === "except") {
      const x = v.match(/^(.*?)\s*->\s*(.+?):\s+(\S.*)$/);
      if (!x) { err(line, "write except: <from> -> <to>: <reason>"); continue; }
      excepts.push({ from: x[1], to: x[2], reason: x[3].trim(), at: at(line), excused: [] });
    } else err(line, `unknown key "${k}" (${[...TYPES, "edges", "level", "tests", "except"].join(", ")})`);
  }
  if (!c.type && !c.errors.length) err(rule.line, `no rule line (${TYPES.map((t) => t + ":").join(", ")})`);
  c.except = excepts.map((x) => ({ exception: x, match: c.type === "acyclic"
    ? { kind: "key", from: globRe(x.from), to: globRe(x.to) }
    : { kind: "edge", from: parseSide(x.from, x.at, c.errors), to: parseSide(x.to, x.at, c.errors) } }));
  if (c.type !== "acyclic" && c.level !== "file") err(rule.line, "level applies to acyclic rules only");
  return c;
}

type RuleFacts = ReturnType<typeof ruleFacts>;
export function ruleFacts({ files, graph, units, fileEdges, owner }: Pick<Facts, "files" | "graph" | "units" | "fileEdges" | "owner">) {
  const edges = [...depEdges({ graph, units, entries: [], fileEdges }), ...packageEdges(files, graph)].filter((e) => KINDS.includes(e.kind));
  return { files, edges, compOf: (f: string): string | null => owner[f] ?? null, exported: (node: string) => !!graph.decls[declOf(node)]?.exported, units: !!units, decls: Object.keys(graph.decls).length };
}

const named = (re: RegExp, name: string) => name.split(".").some((_, i, parts) => re.test(parts.slice(0, i + 1).join(".")));
function matcher(facts: RuleFacts) {
  const one = (s: Selector, ep: Endpoint) => {
    const v = s.value;
    switch (s.kind) {
      case "path": return !!ep.file && s.re.test(ep.file);
      case "module": return !!ep.file && s.exact.test(facts.files[ep.file]?.module ?? "\0");
      case "component": { const c = ep.file && facts.compOf(ep.file); return !!c && (c.startsWith(v + ".") || s.exact.test(c)); }
      case "unit": { if (!ep.node) return false; const [file, name = file] = ep.node.split("#"); return s.memberRe ? s.re.test(file) && named(s.memberRe, name) : named(s.exact, name); }
      case "external": { const n = ep.external; return !!n && (n.split(".")[0] === v || n.split(".").pop() === v || n.startsWith(v + ".") || s.exact.test(n)); }
      case "any": return true;
      case "package": return !!ep.package && s.re.test(ep.package) && (!s.memberRe || (!!ep.export && s.memberRe.test(ep.export)));
    }
    return false;
  };
  const side = (sd: Side, ep: Endpoint) => (sd.pos.length ? sd.pos.some((s) => one(s, ep)) : true) && !sd.neg.some((s) => one(s, ep));
  return { one, side };
}

export const draftRule = (rule: string): ParsedRules => ({
  rules: [{ id: "try", line: 0, statement: "(draft)", reason: "(draft)", block: { rule: true, line: 0, lines: rule.split(/;|\n/).map((text, i) => ({ text, line: i + 1 })) } }],
  problems: [], source: rule, draft: true,
});

export function runRules(facts: RuleFacts, head: string, parsed: ParsedRules) {
  const { one, side } = matcher(facts);
  const files: Endpoint[] = Object.keys(facts.files).map((file) => ({ id: file, file }));
  const problems = [...parsed.problems];
  const at = (line: number) => position(parsed.draft, line);

  const short = (id: string | undefined) => (id ? declName(id) : null);
  const target = (ep: Endpoint) => ep.file ?? (ep.package ? `package:${ep.package}` : ep.id);
  const describe = (e: Edge) => {
    const to = short(e.to.node) ?? e.to.external ?? (e.to.package ? e.to.package + (e.to.export ? `#${e.to.export}` : "") : e.to.file);
    return `${short(e.from.node) ?? path.posix.basename(e.from.file!)} ${EDGES[e.kind]} ${to}`;
  };
  const unmatched = (s: Selector, kinds: Set<EdgeKind>) => {
    const elsewhere = [...new Set(facts.edges.filter((e) => !kinds.has(e.kind) && (one(s, e.from) || one(s, e.to))).map((e) => e.kind))];
    const reached = s.kind === "external" ? [...new Set(facts.edges.filter((e) => kinds.has(e.kind)).flatMap((e) => [e.from.external, e.to.external]).filter((x) => x !== undefined).map((x) => `external:${x}`))] : [];
    if (elsewhere.length) return `${s.raw} is only on ${elsewhere.join(", ")} edges, which the rule's edges: leaves out${reached.length ? `; edges of those kinds reach ${sample(reached, 6)}` : ""}`;
    const exported = s.kind === "package" && s.memberRe ? [...new Set(facts.edges.filter((e) => e.to.package && s.re.test(e.to.package) && e.to.export).map((e) => e.to.export))] : [];
    if (exported.length) return `${s.raw} matches nothing: files import ${s.base}, but never its ${s.member}; they import ${sample(exported, 6)}`;
    return `${s.raw} matches nothing in the files or on any edge: either it is misspelt or the code has none${s.kind === "unit" ? ", or it names something inside a unit, such as a local function or a named generator, which is no unit" : ""}; look its name up with \`atlas query\` or in facts/`;
  };
  const evidence = (es: Edge[]): EvidenceRow[] => [...es].sort((a, b) => EDGE_RANK[a.kind] - EDGE_RANK[b.kind]).slice(0, 4).map((e) => ({ file: e.file, line: e.line, kind: e.kind, what: describe(e) }));

  const results = parsed.rules.map((rule): RuleResult => {
    const c = compileRule(rule, at);
    const res: RuleResult = { id: rule.id, line: rule.line, statement: rule.statement ?? "", reason: rule.reason ?? "", block: (rule.block?.lines ?? []).map((l) => l.text).join("\n"), type: c.type, checked: 0, skippedTests: 0, violations: [], exceptions: [], staleExceptions: [], errors: [] };
    const errs = c.errors;
    if (errs.length) return finish(res, errs);
    const kinds = c.edges ?? new Set(c.type === "acyclic" ? GROUPS.runtime : GROUPS.all);
    res.edgesLabel = c.edgesText ?? (c.type === "acyclic" ? "runtime" : "all");
    const sels = [c.from, c.to, c.scope, ...(c.sets ?? [])].flatMap((s) => s?.all ?? []);
    const endpoints = [...files, ...facts.edges.filter((e) => kinds.has(e.kind)).flatMap((e) => [e.from, e.to])];
    for (const s of sels) if (!endpoints.some((ep) => one(s, ep))) errs.push({ at: s.at, message: unmatched(s, kinds) });
    if (errs.length) return finish(res, errs);
    res.exceptions = c.except.map((x) => x.exception);
    const unitRule = sels.some((s) => s.kind === "unit");
    const insideFile = (e: Edge) => e.from.file === e.to.file && !(unitRule && e.from.node && e.to.node && (e.kind !== "wires" || facts.exported(e.to.node)));
    const pool = facts.edges.filter((e) => kinds.has(e.kind) && e.from.file && !insideFile(e));
    const skipped = (e: Edge) => !c.tests && !!facts.files[e.from.file!]?.test;
    if (c.type === "acyclic") return finish(acyclic(res, c, pool, skipped), errs);
    let considered: Edge[], hits: Edge[];
    if (c.type === "forbid") {
      considered = pool.filter((e) => side(c.from!, e.from));
      hits = considered.filter((e) => side(c.to!, e.to));
    } else if (c.type === "only") {
      considered = pool.filter((e) => side(c.to!, e.to) && !side(c.to!, e.from) && e.from.file !== e.to.file);
      hits = considered.filter((e) => !side(c.from!, e.from));
    } else {
      considered = pool.filter((e) => c.sets!.some((s) => side(s, e.from)));
      hits = considered.filter((e) => c.sets!.some((s) => side(s, e.to) && !side(s, e.from)));
    }
    res.skippedTests = considered.filter(skipped).length;
    res.checked = considered.length - res.skippedTests;
    hits = hits.filter((e) => !skipped(e));
    const groups = new Map<string, { from: string; to: string; edges: Edge[] }>();
    for (const e of hits) {
      const k = `${e.from.file}\t${target(e.to)}`;
      if (!groups.has(k)) groups.set(k, { from: e.from.file!, to: target(e.to), edges: [] });
      groups.get(k)!.edges.push(e);
    }
    for (const g of groups.values()) {
      const ex = c.except.find(({ match: m }) => m.kind === "edge" && g.edges.some((e) => side(m.from, e.from) && side(m.to, e.to)));
      const ids = new Set(g.edges.map((e) => e.to.id));
      const v: Violation = { from: g.from, to: ids.size === 1 && !g.edges[0]!.to.file ? [...ids][0]! : g.to, count: g.edges.length, evidence: evidence(g.edges) };
      (ex ? ex.exception.excused : res.violations).push(v);
    }
    return finish(res, errs);
  });

  function acyclic(res: RuleResult, c: Compiled, pool: Edge[], skipped: (e: Edge) => boolean) {
    const keyOf = (ep: Endpoint) => !ep.file ? null : c.level === "file" ? ep.file : c.level === "module" ? facts.files[ep.file]?.module : c.level === "component" ? facts.compOf(ep.file) : facts.files[ep.file]?.package;
    const pairs = new Map<string, { a: string; b: string; edges: Edge[] }>();
    for (const e of pool) {
      if (!side(c.scope!, e.from) || !side(c.scope!, e.to)) continue;
      const a = keyOf(e.from), b = keyOf(e.to);
      if (!a || !b || a === b) continue;
      if (skipped(e)) { res.skippedTests++; continue; }
      res.checked++;
      const k = `${a}\t${b}`;
      (pairs.get(k) ?? pairs.set(k, { a, b, edges: [] }).get(k)!).edges.push(e);
    }
    const exceptOf = (p: { a: string; b: string }) => c.except.find(({ match: m }) => m.kind === "key" && m.from.test(p.a) && m.to.test(p.b));
    const graphOf = (ps: Iterable<{ a: string; b: string }>) => { const g: Record<string, string[]> = {}; for (const p of ps) (g[p.a] ??= []).push(p.b); return g; };
    const comp = new Map<string, number>();
    scc(graphOf(pairs.values())).forEach((cs, i) => cs.forEach((n) => comp.set(n, i)));
    for (const p of pairs.values()) {
      const x = exceptOf(p);
      if (x && comp.get(p.a) === comp.get(p.b)) x.exception.excused.push({ from: p.a, to: p.b, count: p.edges.length, evidence: evidence(p.edges) });
    }
    const kept = [...pairs.values()].filter((p) => !exceptOf(p));
    const g = graphOf(kept);
    for (const members of cycles(g)) {
      const cycle = shortestCycle(g, members), group = new Set(members);
      const steps = cycle.slice(0, -1).map((a, i) => pairs.get(`${a}\t${cycle[i + 1]}`)!);
      const inside = [...steps, ...kept.filter((p) => group.has(p.a) && group.has(p.b) && !steps.includes(p))];
      res.violations.push({ from: cycle[0], to: cycle.slice(1).join(" -> "), members, count: inside.length, cycle, evidence: inside.slice(0, CYCLE_EVIDENCE).map((p) => evidence(p.edges)[0]) });
    }
    return res;
  }

  function finish(res: RuleResult, errs: RuleError[]) {
    if (!errs.length && !res.checked) errs.push({ at: at(res.line), message: `examines no edge once its ! exclusions, tests: and edges: apply${res.skippedTests ? ` (${res.skippedTests} start in test files; tests: include checks them)` : ""}${res.type === "only" ? "; only: A -> B skips edges that start inside B or in the file of the B they reach, so to limit what B's own files do, write forbid: B, !A -> <target>" : ""}` });
    res.errors = errs.map((e) => `${e.at}: ${e.message}`);
    res.staleExceptions = res.exceptions.filter((x) => !x.excused.length);
    res.exceptions = res.exceptions.filter((x) => x.excused.length);
    res.status = res.errors.length ? "invalid" : res.violations.length ? "violated" : res.exceptions.length ? "holds with exceptions" : "holds";
    for (const e of errs) problems.push(`${e.at}: ${res.id}: ${e.message}`);
    for (const v of res.violations) {
      const ev = v.evidence[0];
      problems.push(`rule ${res.id} violated: ${violationLabel(v)} at ${ev.file}:${ev.line} (${ev.what})${v.cycle ? `, one of ${v.count} edges inside a group of ${v.members!.length}` : v.count > 1 ? `, ${v.count} edges` : ""}; fix it or list it as except: <from> -> <to>: <reason>`);
    }
    for (const x of res.staleExceptions) problems.push(`${x.at}: ${res.id}: exception ${x.from} -> ${x.to} matches no violation any more; remove it`);
    return res;
  }

  const count = (s: string) => results.filter((r) => r.status === s).length;
  const summary = { rules: results.length, holds: count("holds"), excepted: count("holds with exceptions"), exceptions: results.reduce((n, r) => n + r.exceptions.length, 0), violated: count("violated"), invalid: count("invalid") };
  return { head, facts: { edges: facts.edges.length, declarations: facts.decls, units: facts.units }, summary, rules: results, problems, parseProblems: parsed.problems, source: parsed.source };
}

export const ruleCounts = (s: RulesResult["summary"]): [number, string][] => ([
  [s.holds, pluralWord(s.holds, "holds", "hold")],
  [s.excepted, `${pluralWord(s.excepted, "holds", "hold")} with ${plural(s.exceptions, "known exception")}`],
  [s.violated, "violated"],
  [s.invalid, "invalid"],
] as [number, string][]).filter(([n]) => n);
export const describeRules = (s: RulesResult["summary"]) => ruleCounts(s).map(([n, label]) => `${n} ${label}`).join(", ") || "none to check";
