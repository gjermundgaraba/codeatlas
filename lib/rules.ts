// Architecture rules: invariants over the dependency facts, checked on every `atlas check`.
//
// The rules live in <atlas>/content/rules.md, one `## <id>` section per rule:
//
//   ## web-not-server
//   The web app never imports server code.
//
//   Reason: the browser bundle must not pull in Node code; the guide says so ⟦CONTRIBUTING.md#L40-L42⟧.
//
//   ```rule
//   forbid: path:apps/web/** -> path:apps/server/**
//   except: apps/web/src/dev-proxy.ts -> apps/server/src/config.ts: dev-only proxy reads the port; tracked in #123
//   ```
//
// A rule block holds one rule line and options:
//   forbid: <A> -> <B>         nothing matching A depends on anything matching B
//   only: <A> -> <B>           only A (and B itself) may depend on B
//   independent: <A>, <B>, …   none of them depends on another
//   acyclic: <scope>           no dependency cycle among the scope's files, modules, components or packages
//   edges: all | runtime | imports | refs | units | types | <kind>, …   which facts count (default: all;
//                              acyclic: runtime). Kinds: import, import-type, package, package-type, ref, ref-type,
//                              yields, composes, provides.
//   level: file | module | component | package     acyclic only (default: file)
//   tests: include             count edges from test files too (default: tests are exempt)
//   except: <from> -> <to>: <reason>   a known violation, allowed while it is listed; each side is a glob
//                              over file paths, declaration or unit names, external services and packages
//
// A side (A, B) is a comma list of selectors; `!` negates one. Selectors:
//   path:<glob>        files (`**`, `*`; a bare directory matches everything under it). Bare globs
//                      containing `/` or `*` are paths.
//   module:<name>      a module from facts/modules.json (globs allowed)
//   component:<id>     a model component, `container.component` or a whole `container` (atlas.json model)
//   unit:<name>        a declaration or Effect unit by name or id: a service, a layer (`Name.layer`), a function
//   external:<name>    an external Effect service such as SqlClient (from facts/units.json)
//   package:<glob>     an imported third-party package or module, such as `pg` or `@effect/sql*`
//
// Facts used: edges.json (file imports, typeOnly), files.json (external imports), graph.json (declaration
// references, value or type) and units.json (a layer or function that yields a service, layer composition,
// a layer providing a service; a yield of an external service such as SqlClient is a dependency on it).
import fs from "node:fs";
import path from "node:path";
import { CITE_RE, esc, hash16, readJSON, revReader, writeJSON, type Atlas, type CitedMap } from "./util.ts";
import { citationGroups } from "./content.ts";
import type { Claim, Evidence } from "./check.ts";
import type { Files, FileEdge, Graph, Units } from "./facts.ts";

interface Endpoint { file?: string; node?: string; external?: string; package?: string | undefined }
interface DepEdge { from: Endpoint; to: Endpoint; kind: string; file: string; line?: number; spec?: string | undefined; names?: string[] }
interface Selector { raw: string; neg: boolean; kind: string; value: string; re: RegExp; exact: RegExp }
interface Side { pos: Selector[]; neg: Selector[]; all: Selector[] }
interface BlockLine { text: string; line: number }
interface Block { rule: boolean; lines: BlockLine[]; line: number }
export interface RuleSection { id: string; line: number; block: Block | null; statement?: string; reason?: string; reasonLine?: number }
interface Except { from: string; to: string; reason: string; line: number; fromRe: RegExp; toRe: RegExp; used: number }
interface Compiled {
  type: string | null; edges: Set<string> | null; edgesText?: string; level: string; tests: boolean; except: Except[]; errors: string[];
  from?: Side; to?: Side; sets?: Side[]; scope?: Side;
}
export interface EvidenceRow { file: string; line: number; kind: string; what: string }
interface Violation { from: string; to: string; count: number; evidence: EvidenceRow[]; members?: string[]; cycle?: string[]; reason?: string }
export interface RuleResult {
  id: string; line: number; statement: string; reason: string; block: string; type: string | null; checked: number;
  violations: Violation[]; exceptions: Violation[]; unusedExceptions: { from: string; to: string; reason: string; line: number }[]; errors: string[];
  edges?: string[]; edgesLabel?: string; status?: string;
}
export type RulesResult = ReturnType<typeof runRules>;

const KINDS = ["import", "import-type", "package", "package-type", "ref", "ref-type", "yields", "composes", "provides"];
const GROUPS: Record<string, string[]> = {
  all: KINDS, runtime: KINDS.filter((k) => !k.endsWith("-type")), imports: ["import", "import-type", "package", "package-type"],
  refs: ["ref", "ref-type"], units: ["yields", "composes", "provides"], types: ["import-type", "package-type", "ref-type"],
};
const TYPES = ["forbid", "only", "independent", "acyclic"];
const SELECTORS = ["path", "module", "component", "unit", "external", "package"];
const LEVELS = ["file", "module", "component", "package"];
const VERB: Record<string, string> = { import: "imports", "import-type": "imports types from", package: "imports package", "package-type": "imports types from package", ref: "uses", "ref-type": "uses the type", yields: "yields", composes: "composes", provides: "provides" };
// Which edge shows a dependency best: a `yield*` or a reference points at the line that uses it.
const RANK: Record<string, number> = { yields: 0, composes: 1, provides: 2, ref: 3, import: 4, package: 5, "ref-type": 6, "import-type": 7, "package-type": 8 };

// --- Globs --------------------------------------------------------------------------------------
const reEsc = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
function globBody(g: string) {
  let s = "";
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith("**/", i)) { s += "(?:.*/)?"; i += 2; }
    else if (g.startsWith("**", i)) { s += ".*"; i += 1; }
    else if (g[i] === "*") s += "[^/]*";
    else if (g[i] === "?") s += "[^/]";
    else s += reEsc(g[i]!);
  }
  return s;
}
/** A path-like glob: without wildcards it matches the path itself and everything under it. */
const globRe = (g: string) => (/[*?]/.test(g) ? new RegExp(`^${globBody(g)}$`) : new RegExp(`^${reEsc(g.replace(/\/$/, ""))}(?:/.*)?$`));
const exactRe = (g: string) => new RegExp(`^${globBody(g)}$`);

// --- Parsing ------------------------------------------------------------------------------------
/** Splits rules.md into an intro and rule sections: id, statement, reason, and the ```rule block. */
export function parseRules(text: string) {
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
        if (fence.rule && cur) { if (cur.block) problems.push(`rules.md:${fence.line}: ${cur.id}: more than one rule block`); else cur.block = fence; }
        fence = null;
      } else fence.lines.push({ text: line, line: ln });
      return;
    }
    const f = line.match(/^\s*```\s*(\S*)/);
    if (f) {
      endPara();
      fence = { rule: f[1] === "rule", lines: [], line: ln };
      if (fence.rule && !cur) problems.push(`rules.md:${ln}: rule block before the first "## <id>" heading`);
      return;
    }
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { endPara(); cur = { id: h[1]!, line: ln, block: null }; rules.push(cur); return; }
    if (!cur) return;
    if (!line.trim() || /^#/.test(line)) { endPara(); return; }
    (para ??= { line: ln, text: [] }).text.push(line.trim());
  });
  endPara();
  const seen = new Set();
  for (const r of rules) {
    const at = `rules.md:${r.line}: ${r.id}`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(r.id)) problems.push(`${at}: rule ids are kebab-case, such as web-not-server`);
    if (seen.has(r.id)) problems.push(`${at}: duplicate rule id`);
    seen.add(r.id);
    if (!r.statement) problems.push(`${at}: needs a plain-language statement below the heading`);
    if (!r.reason) problems.push(`${at}: needs a "Reason:" paragraph with a citation`);
    else if (!new RegExp(CITE_RE.source).test(r.reason)) problems.push(`rules.md:${r.reasonLine}: ${r.id}: the reason needs a ⟦path#La-Lb⟧ or commit:<sha> citation`);
    if (!r.block) problems.push(`${at}: needs a \`\`\`rule block`);
  }
  return { rules, problems };
}

function parseSelector(raw: string, errors: string[]): Selector | null {
  let s = raw.trim(), neg = false;
  if (s.startsWith("!")) { neg = true; s = s.slice(1).trim(); }
  let m = s.match(/^([a-z]+):(.+)$/);
  let parts: string[] | null = m;
  if (m && m[1] === "decl") parts = [m[0], "unit", m[2]!];
  if (!parts && /[/*]/.test(s)) parts = [s, "path", s];
  if (!parts || !SELECTORS.includes(parts[1]!)) { errors.push(`"${raw.trim()}" is not a selector; write ${SELECTORS.map((k) => k + ":").join(", ")} or a path glob`); return null; }
  const value = parts[2]!.trim();
  return { raw: raw.trim(), neg, kind: parts[1]!, value, re: globRe(value), exact: exactRe(value) };
}
function parseSide(text: string, errors: string[]): Side {
  const sels = text.split(",").map((x) => x.trim()).filter(Boolean).map((x) => parseSelector(x, errors)).filter((x): x is Selector => !!x);
  if (!sels.length) errors.push(`empty side in "${text}"`);
  return { pos: sels.filter((s) => !s.neg), neg: sels.filter((s) => s.neg), all: sels };
}

/** The machine form of one rule block. */
export function compileRule(block: Block | null | undefined) {
  const c: Compiled = { type: null, edges: null, level: "file", tests: false, except: [], errors: [] };
  for (const { text, line } of block?.lines ?? []) {
    if (!text.trim() || /^\s*#/.test(text)) continue;
    const m = text.trim().match(/^([a-z]+)\s*:\s*(.*)$/);
    if (!m) { c.errors.push(`line ${line}: expected "key: value"`); continue; }
    const k = m[1]!, v = m[2]!;
    if (TYPES.includes(k)) {
      if (c.type) { c.errors.push(`line ${line}: a block holds one rule; "${c.type}" is already set`); continue; }
      c.type = k;
      if (k === "forbid" || k === "only") {
        const parts = v.split(/\s*->\s*/);
        if (parts.length !== 2) { c.errors.push(`line ${line}: write ${k}: <A> -> <B>`); continue; }
        c.from = parseSide(parts[0]!, c.errors);
        c.to = parseSide(parts[1]!, c.errors);
      } else if (k === "independent") {
        c.sets = v.split(",").map((x) => parseSide(x, c.errors));
        if (c.sets.length < 2) c.errors.push(`line ${line}: independent needs at least two selectors`);
      } else c.scope = parseSide(v, c.errors);
    } else if (k === "edges") {
      const kinds = v.split(",").map((x) => x.trim()).filter(Boolean).flatMap((x) => GROUPS[x] ?? (KINDS.includes(x) ? [x] : (c.errors.push(`line ${line}: unknown edge kind "${x}" (${[...Object.keys(GROUPS), ...KINDS].join(", ")})`), [])));
      c.edges = new Set(kinds);
      c.edgesText = v.trim();
    } else if (k === "level") {
      if (!LEVELS.includes(v.trim())) c.errors.push(`line ${line}: level is one of ${LEVELS.join(", ")}`);
      c.level = v.trim();
    } else if (k === "tests") {
      if (!/^(include|exclude)$/.test(v.trim())) c.errors.push(`line ${line}: tests is include or exclude`);
      c.tests = v.trim() === "include";
    } else if (k === "except") {
      const x = v.match(/^(\S+)\s*->\s*(\S+?):\s+(\S.*)$/);
      if (!x) { c.errors.push(`line ${line}: write except: <from> -> <to>: <reason>`); continue; }
      const pat = (p: string) => p.replace(/^(path|module|component|unit|decl|external|package):/, "");
      c.except.push({ from: pat(x[1]!), to: pat(x[2]!), reason: x[3]!.trim(), line, fromRe: globRe(pat(x[1]!)), toRe: globRe(pat(x[2]!)), used: 0 });
    } else c.errors.push(`line ${line}: unknown key "${k}" (${[...TYPES, "edges", "level", "tests", "except"].join(", ")})`);
  }
  if (!c.type && !c.errors.length) c.errors.push(`no rule line (${TYPES.map((t) => t + ":").join(", ")})`);
  if (c.type !== "acyclic" && c.level !== "file") c.errors.push("level applies to acyclic rules only");
  return c;
}

// --- Facts ----------------------------------------------------------------------------------------
/** Every dependency the facts know, as edges between endpoints {file, node, external, package}. */
export function loadFacts(atlas: Atlas) {
  const files: Files = readJSON(atlas.facts("files.json"), {});
  const graph: Graph = readJSON(atlas.facts("graph.json"), { decls: {}, refs: [] });
  const units: Units | null = readJSON(atlas.facts("units.json"), null);
  const edges: DepEdge[] = [];
  const specOf = (f: string, t: string) => files[f]?.imports.find((i) => i.file === t)?.spec;
  for (const e of readJSON(atlas.facts("edges.json"), []) as FileEdge[]) edges.push({ from: { file: e.from }, to: { file: e.to }, kind: e.typeOnly ? "import-type" : "import", file: e.from, spec: specOf(e.from, e.to), names: e.names });
  for (const [f, r] of Object.entries(files)) {
    const kinds = new Map<string, string>();
    for (const i of r.imports) if (i.external && kinds.get(i.spec) !== "package") kinds.set(i.spec, i.typeOnly ? "package-type" : "package");
    for (const [spec, kind] of kinds) edges.push({ from: { file: f }, to: { package: spec }, kind, file: f, spec });
  }
  for (const r of graph.refs) {
    const a = graph.decls[r.from], b = graph.decls[r.to];
    if (a && b) edges.push({ from: { file: a.file, node: r.from }, to: { file: b.file, node: r.to }, kind: r.kind === "type" ? "ref-type" : "ref", file: a.file, line: r.line });
  }
  if (units) {
    const mod = Object.fromEntries(units.externals.map((x) => [x.name, x.module]));
    const ep = (id: string): Endpoint => (id.startsWith("external:") ? { external: id.slice(9), package: mod[id.slice(9)] } : { file: id.split("#")[0]!, node: id });
    for (const u of units.uses) edges.push({ from: ep(u.from), to: ep(u.to), kind: "yields", file: u.file, line: u.line });
    for (const L of units.layers) {
      for (const c of L.composes) edges.push({ from: ep(L.id), to: ep(c), kind: "composes", file: L.file, line: L.start });
      for (const p of L.provides) edges.push({ from: ep(L.id), to: ep(p), kind: "provides", file: L.file, line: L.start });
    }
  }
  return { files, edges, compOf: componentResolver(atlas), units: !!units, decls: Object.keys(graph.decls).length };
}

// The file-to-component mapping `atlas analyze` wrote (lib/analyze/model.ts).
function componentResolver(atlas: Atlas) {
  const owner: Record<string, string> = readJSON(atlas.facts("model-map.json"), {});
  return (f: string): string | null => owner[f] ?? null;
}

function matcher(facts: ReturnType<typeof loadFacts>) {
  const one = (s: Selector, ep: Endpoint) => {
    const v = s.value;
    switch (s.kind) {
      case "path": return !!ep.file && s.re.test(ep.file);
      case "module": return !!ep.file && s.exact.test(facts.files[ep.file]?.module ?? "\0");
      case "component": { const c = ep.file && facts.compOf(ep.file); return !!c && (c.startsWith(v + ".") || s.exact.test(c)); }
      case "unit": { if (!ep.node) return false; const name = ep.node.split("#")[1] ?? ep.node; return ep.node === v || name.startsWith(v + ".") || s.exact.test(name); }
      case "external": { const n = ep.external; return !!n && (n.split(".")[0] === v || n.split(".").pop() === v || n.startsWith(v + ".") || s.exact.test(n)); }
      case "package": return !!ep.package && s.re.test(ep.package);
    }
    return false;
  };
  const side = (sd: Side, ep: Endpoint) => (sd.pos.length ? sd.pos.some((s) => one(s, ep)) : true) && !sd.neg.some((s) => one(s, ep));
  return { one, side };
}

// --- Evaluation ---------------------------------------------------------------------------------
/** Evaluates rules.md text; returns per-rule results and the problems `atlas check` reports. */
export function runRules(atlas: Atlas, text: string, { only }: { only?: RuleSection[] | undefined } = {}) {
  const parsed = only ? { rules: only, problems: [] as string[] } : parseRules(text);
  const facts = loadFacts(atlas);
  const head = fs.readFileSync(atlas.facts("head.txt"), "utf8").trim();
  const lines = revReader(atlas.git, head);
  const { one, side } = matcher(facts);
  const endpoints: Endpoint[] = [...Object.keys(facts.files).map((file) => ({ file })), ...facts.edges.flatMap((e) => [e.from, e.to])];
  const problems = [...parsed.problems];

  const lineOf = (e: DepEdge) => {
    if (e.line) return e.line;
    const L = lines(e.file) ?? [];
    const spec = e.spec ?? "";
    const q = [`"${spec}"`, `'${spec}'`, `\`${spec}\``];
    let i = spec ? L.findIndex((l) => q.some((x) => l.includes(x))) : -1;
    if (i < 0 && spec) { const py = new RegExp(`^\\s*(from\\s+${reEsc(spec)}\\s+import\\b|import\\s+.*\\b${reEsc(spec)}\\b)`); i = L.findIndex((l) => py.test(l)); }
    return (e.line = i >= 0 ? i + 1 : 1);
  };
  const short = (id: string | undefined) => (id ? id.split("#")[1] ?? id : null);
  const target = (ep: Endpoint) => ep.file ?? (ep.external ? `external:${ep.external}` : `package:${ep.package}`);
  const describe = (e: DepEdge) => {
    const to = short(e.to.node) ?? e.to.external ?? (e.to.package && !e.to.external ? e.to.package : e.to.file);
    return `${short(e.from.node) ?? path.posix.basename(e.from.file!)} ${VERB[e.kind]} ${to}`;
  };
  const evidence = (es: DepEdge[]): EvidenceRow[] => [...es].sort((a, b) => RANK[a.kind]! - RANK[b.kind]!).slice(0, 4).map((e) => ({ file: e.file, line: lineOf(e), kind: e.kind, what: describe(e) }));

  const results = parsed.rules.map((rule): RuleResult => {
    const c = compileRule(rule.block);
    const res: RuleResult = { id: rule.id, line: rule.line, statement: rule.statement ?? "", reason: rule.reason ?? "", block: (rule.block?.lines ?? []).map((l) => l.text).join("\n"), type: c.type, checked: 0, violations: [], exceptions: [], unusedExceptions: [], errors: [...c.errors] };
    const sels = [c.from, c.to, c.scope, ...(c.sets ?? [])].filter((s): s is Side => !!s).flatMap((s) => s.all);
    for (const s of sels) if (!endpoints.some((ep) => one(s, ep))) res.errors.push(`${s.raw} matches nothing in the facts`);
    if (res.errors.length) return finish(res);
    const kinds = c.edges ?? new Set(c.type === "acyclic" ? GROUPS.runtime : GROUPS.all);
    res.edges = [...kinds];
    res.edgesLabel = c.edgesText ?? (c.type === "acyclic" ? "runtime" : "all");
    // Edges inside one file count only for rules between units, such as a layer and a service in one file.
    const unitRule = sels.some((s) => s.kind === "unit");
    const pool = facts.edges.filter((e) => kinds.has(e.kind) && e.from.file && (c.tests || !facts.files[e.from.file]?.test) && !(e.from.file === e.to.file && !(unitRule && e.from.node && e.to.node)));

    if (c.type === "acyclic") return finish(acyclic(res, c, pool));
    let considered: DepEdge[], hits: DepEdge[];
    if (c.type === "forbid") {
      considered = pool.filter((e) => side(c.from!, e.from));
      hits = considered.filter((e) => side(c.to!, e.to));
    } else if (c.type === "only") {
      considered = pool.filter((e) => side(c.to!, e.to) && !side(c.to!, e.from));
      hits = considered.filter((e) => !side(c.from!, e.from));
    } else {
      considered = pool.filter((e) => c.sets!.some((s) => side(s, e.from)));
      hits = considered.filter((e) => c.sets!.some((s) => side(s, e.to) && !side(s, e.from)));
    }
    res.checked = considered.length;
    const groups = new Map<string, { from: string; to: string; edges: DepEdge[] }>();
    for (const e of hits) {
      const k = `${e.from.file}\t${target(e.to)}`;
      if (!groups.has(k)) groups.set(k, { from: e.from.file!, to: target(e.to), edges: [] });
      groups.get(k)!.edges.push(e);
    }
    for (const g of groups.values()) {
      const froms = [g.from, ...g.edges.flatMap((e) => [e.from.node, short(e.from.node)])].filter((x): x is string => !!x);
      const tos = [g.to, ...g.edges.flatMap((e) => [e.to.file, e.to.node, short(e.to.node), e.to.external, e.to.external?.split(".")[0], e.to.package])].filter((x): x is string => !!x);
      const ex = c.except.find((x) => froms.some((f) => x.fromRe.test(f)) && tos.some((t) => x.toRe.test(t)));
      const v: Violation = { from: g.from, to: g.to, count: g.edges.length, evidence: evidence(g.edges) };
      if (ex) { ex.used++; res.exceptions.push({ ...v, reason: ex.reason }); } else res.violations.push(v);
    }
    res.unusedExceptions = c.except.filter((x) => !x.used).map((x) => ({ from: x.from, to: x.to, reason: x.reason, line: x.line }));
    return finish(res);
  });

  function acyclic(res: RuleResult, c: Compiled, pool: DepEdge[]) {
    const keyOf = (ep: Endpoint) => !ep.file ? null : c.level === "file" ? ep.file : c.level === "module" ? facts.files[ep.file]?.module : c.level === "component" ? facts.compOf(ep.file) : facts.files[ep.file]?.package;
    const pairs = new Map<string, { a: string; b: string; edges: DepEdge[] }>();
    for (const e of pool) {
      if (!side(c.scope!, e.from) || !side(c.scope!, e.to)) continue;
      const a = keyOf(e.from), b = keyOf(e.to);
      if (!a || !b || a === b) continue;
      res.checked++;
      const k = `${a}\t${b}`;
      (pairs.get(k) ?? pairs.set(k, { a, b, edges: [] }).get(k)!).edges.push(e);
    }
    const exceptOf = (p: { a: string; b: string }) => c.except.find((x) => x.fromRe.test(p.a) && x.toRe.test(p.b));
    const graphOf = (ps: Iterable<{ a: string; b: string }>) => { const g: Record<string, string[]> = {}; for (const p of ps) (g[p.a] ??= []).push(p.b); return g; };
    const comp = new Map<string, number>();
    scc(graphOf(pairs.values())).forEach((cs, i) => cs.forEach((n) => comp.set(n, i)));
    for (const p of pairs.values()) {
      const x = exceptOf(p);
      if (x && comp.get(p.a) === comp.get(p.b)) { x.used++; res.exceptions.push({ from: p.a, to: p.b, count: p.edges.length, evidence: evidence(p.edges), reason: x.reason }); }
    }
    const kept = [...pairs.values()].filter((p) => !exceptOf(p));
    const g = graphOf(kept);
    for (const members of scc(g).filter((cs) => cs.length > 1)) {
      // The shortest cycle through the component's first member, as evidence.
      const inC = new Set(members), start = members[0]!, prev = new Map<string, string | null>([[start, null]]);
      let q = [start], hit: string | null = null;
      while (q.length && !hit) {
        const next: string[] = [];
        for (const n of q) for (const m of g[n] ?? []) {
          if (!inC.has(m)) continue;
          if (m === start) { hit = n; break; }
          if (!prev.has(m)) { prev.set(m, n); next.push(m); }
        }
        q = hit ? [] : next;
      }
      const cycle = [start];
      for (let n = hit; n && n !== start; n = prev.get(n) ?? null) cycle.splice(1, 0, n);
      cycle.push(start);
      const steps = cycle.slice(0, -1).map((a, i) => pairs.get(`${a}\t${cycle[i + 1]}`));
      res.violations.push({ from: start, to: cycle.slice(1).join(" -> "), members, count: members.length, cycle, evidence: steps.map((p) => evidence(p!.edges)[0]!) });
    }
    res.unusedExceptions = c.except.filter((x) => !x.used).map((x) => ({ from: x.from, to: x.to, reason: x.reason, line: x.line }));
    return res;
  }

  function finish(res: RuleResult) {
    res.status = res.errors.length ? "invalid" : res.violations.length ? "violated" : res.exceptions.length ? "holds with exceptions" : "holds";
    const at = `rules.md:${res.line}: ${res.id}`;
    for (const e of res.errors) problems.push(`${at}: ${e}`);
    for (const v of res.violations) {
      const ev = v.evidence[0]!;
      problems.push(`rule ${res.id} violated: ${v.cycle ? `cycle ${v.cycle.join(" -> ")}` : `${v.from} -> ${v.to}`} at ${ev.file}:${ev.line} (${ev.what})${v.count > 1 && !v.cycle ? `, ${v.count} edges` : ""}; fix it or list it as except: <from> -> <to>: <reason>`);
    }
    for (const x of res.unusedExceptions) problems.push(`rules.md:${res.line}: ${res.id}: exception ${x.from} -> ${x.to} matches no violation any more; remove it`);
    return res;
  }

  const count = (s: string) => results.filter((r) => r.status === s).length;
  const summary = { rules: results.length, holds: count("holds"), excepted: count("holds with exceptions"), exceptions: results.reduce((n, r) => n + r.exceptions.length, 0), violated: count("violated"), invalid: count("invalid") };
  return { head, facts: { edges: facts.edges.length, declarations: facts.decls, units: facts.units }, summary, rules: results, problems, source: text };
}

/** The `atlas check` hook: verifies the reasons' citations as claims, evaluates the rules, writes build/rules.json. */
export function checkRules(atlas: Atlas, { evidenceFor, hasCommit, problems, claims }: { evidenceFor: (p: string, a: number, b: number, where: string) => Evidence; hasCommit: (sha: string) => boolean; problems: string[]; claims: Claim[] }) {
  const f = atlas.content("rules.md");
  if (!fs.existsSync(f)) { fs.rmSync(atlas.build("rules.json"), { force: true }); return null; }
  const text = fs.readFileSync(f, "utf8");
  // Claim ids follow the site's renderMarkdown, which skips fenced blocks: invariants#<n>.
  let n = 0, fence = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*```/.test(line)) { fence = !fence; return; }
    if (fence) return;
    for (const g of citationGroups(line)) {
      const where = `rules.md:${i + 1}`;
      const evidence = g.items.map((m) => {
        if (!m[4]) return evidenceFor(m[1]!.trim(), +m[2]!, +(m[3] ?? m[2]!), where);
        const ok = hasCommit(m[4]);
        if (!ok) problems.push(`${where}: unknown commit ${m[4]}`);
        return { commit: m[4], ok };
      });
      claims.push({ id: `invariants#${++n}`, key: hash16("invariants\n" + g.claim), kind: "page", page: "invariants", line: i + 1, claim: g.claim, evidence });
    }
  });
  const r = runRules(atlas, text);
  problems.push(...r.problems);
  writeJSON(atlas.build("rules.json"), r);
  return r.summary;
}

// --- Site -----------------------------------------------------------------------------------------
const STATUS_BADGE: Record<string, string> = { holds: "confirmed", "holds with exceptions": "partial", violated: "wrong", invalid: "unsupported" };

/** The Invariants page: rules.md rendered with each rule's verdict and evidence in place of its block. */
export function invariantsPage(result: RulesResult, { render, cite }: { render: (md: string) => { html: string; ev: CitedMap }; cite: (ev: CitedMap, m: (string | null | undefined)[]) => string }) {
  const byId = new Map(result.rules.map((r) => [r.id, r]));
  const badge = (r: RuleResult) => `<span class="badge ${STATUS_BADGE[r.status!]}">${esc(r.status)}</span>`;
  let fence: string | null = null, pending: string | null = null;
  const out: string[] = [];
  if (!/^#\s/m.test(result.source.split(/^##\s/m)[0]!)) out.push("# Invariants", "");
  // Each rule's block becomes a panel at the end of its section; the summary goes before the first rule.
  for (const line of result.source.split("\n")) {
    if (fence) {
      const end = /^\s*```\s*$/.test(line);
      if (fence !== "rule") out.push(line);
      if (end) fence = null;
      continue;
    }
    const f = line.match(/^\s*```\s*(\S*)/);
    if (f) { fence = f[1] === "rule" ? "rule" : "code"; if (fence === "code") out.push(line); continue; }
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      out.push("", pending ?? "<!--rules-summary-->", "");
      pending = `<!--rule:${h[1]}-->`;
      const r = byId.get(h[1]!);
      out.push(`<h2 id="rule-${esc(h[1])}">${esc(h[1])} ${r ? badge(r) : ""}</h2>`, "");
      continue;
    }
    out.push(line);
  }
  out.push("", pending ?? "<!--rules-summary-->", "");
  const { html, ev } = render(out.join("\n"));
  const chip = (e: EvidenceRow) => cite(ev, [null, e.file, String(e.line), String(e.line)]);
  const evList = (v: Violation) => v.evidence.map((e) => `${chip(e)} <span class="ui-muted">${esc(e.what)}</span>`).join("<br>");
  const inline = (t: string) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>");
  const item = (v: Violation) => `<li>${v.cycle ? v.cycle.map((x) => `<code>${esc(x)}</code>`).join(" → ") : `<code>${esc(v.from)}</code> → <code>${esc(v.to)}</code>`}${v.cycle ? ` <span class="ui-muted">(cycle group of ${v.members!.length}: ${esc(v.members!.join(", "))})</span>` : v.count > 1 ? ` <span class="ui-muted">(${v.count} edges)</span>` : ""}<div>${evList(v)}</div></li>`;
  const items = (xs: Violation[]) => `<ul>${xs.slice(0, 60).map(item).join("")}${xs.length > 60 ? `<li>… ${xs.length - 60} more in build/rules.json</li>` : ""}</ul>`;
  const list = (title: string, xs: Violation[]) => {
    if (!xs.length) return "";
    if (!xs[0]!.reason) return `<h4>${title} (${xs.length})</h4>${items(xs)}`;
    // Known exceptions, one group per `except:` line, under its reason.
    const byReason = new Map<string, Violation[]>();
    for (const x of xs) (byReason.get(x.reason!) ?? byReason.set(x.reason!, []).get(x.reason!)!).push(x);
    return `<h4>${title} (${xs.length})</h4>${[...byReason].map(([r, g]) => `<p><em>Allowed because:</em> ${inline(r)}</p>${items(g)}`).join("")}`;
  };
  const panel = (r: RuleResult) => `<div class="rule-panel"><pre style="white-space:pre-wrap"><code>${esc(r.block.trim())}</code></pre>
<p class="ui-caption">${r.status === "invalid" ? "Not evaluated." : `${r.checked} ${r.type === "acyclic" ? "edges inside the scope" : "edges examined"} (${esc(r.edgesLabel ?? "")}); ${r.violations.length} violations, ${r.exceptions.length} known exceptions.`}</p>
${r.errors.length ? `<ul>${r.errors.map((e) => `<li class="marker">${esc(e)}</li>`).join("")}</ul>` : ""}${list("Violations", r.violations)}${list("Known exceptions", r.exceptions)}${r.unusedExceptions.length ? `<p class="marker">Stale exceptions: ${r.unusedExceptions.map((x) => esc(`${x.from} -> ${x.to}`)).join(", ")}</p>` : ""}</div>`;
  const s = result.summary;
  const summary = `<div class="stats"><div class="stat"><div class="v">${s.rules}</div><div class="l">rules</div></div><div class="stat"><div class="v">${s.holds}</div><div class="l">hold</div></div><div class="stat"><div class="v">${s.excepted}</div><div class="l">hold with ${s.exceptions} known exceptions</div></div><div class="stat"><div class="v">${s.violated}</div><div class="l">violated</div></div>${s.invalid ? `<div class="stat"><div class="v">${s.invalid}</div><div class="l">invalid</div></div>` : ""}</div>
<p class="ui-caption">Checked by <code>atlas check</code> at <code>${esc(result.head.slice(0, 8))}</code> against ${result.facts.edges} dependency facts: file imports, ${result.facts.declarations ? "declaration references" : "no declaration graph"}${result.facts.units ? ", Effect units" : ""}. A violation fails the check unless the rule lists it as a known exception.</p>
<table><thead><tr><th>Rule</th><th>Statement</th><th>Status</th></tr></thead><tbody>${result.rules.map((r) => `<tr><td style="white-space:nowrap"><a href="#rule-${esc(r.id)}"><code>${esc(r.id)}</code></a></td><td>${inline(r.statement)}</td><td>${badge(r)}</td></tr>`).join("")}</tbody></table>`;
  const body = html.replace("<!--rules-summary-->", summary).replace(/<!--rule:([^>]+)-->/g, (_, id: string) => (byId.has(id) ? panel(byId.get(id)!) : ""));
  return { body: `<article class="prose">${body}</article>`, ev };
}

// Tarjan's strongly connected components.
function scc(g: Record<string, string[]>) {
  let i = 0;
  const idx: Record<string, number> = {}, low: Record<string, number> = {}, on = new Set<string>(), st: string[] = [], out: string[][] = [];
  const nodes = new Set([...Object.keys(g), ...Object.values(g).flat()]);
  const strong = (v: string) => {
    idx[v] = low[v] = i++; st.push(v); on.add(v);
    for (const w of g[v] ?? []) {
      if (!(w in idx)) { strong(w); low[v] = Math.min(low[v]!, low[w]!); }
      else if (on.has(w)) low[v] = Math.min(low[v]!, idx[w]!);
    }
    if (low[v] === idx[v]) { const c: string[] = []; let w; do { w = st.pop()!; on.delete(w); c.push(w); } while (w !== v); out.push(c.sort()); }
  };
  for (const v of nodes) if (!(v in idx)) strong(v);
  return out;
}
