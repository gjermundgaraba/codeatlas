import * as Effect from "effect/Effect";
import { exists, readText, trackedFiles, writeJSONL, type Atlas, type Io, type Lines } from "./core/io.ts";
import { loadFacts } from "./facts/load.ts";
import { citedRange, citationGroups, markdownLines } from "./claims/citations.ts";
import { hash16, loadAudits, describeAudits, type Audit, type Claim, type Problem, type Evidence, type LineEvidence } from "./claims/claims.ts";
import { plural } from "./core/text.ts";
import { embedPattern, uncitedEndings, loadPages, proseEmbeds, type Embed } from "./claims/pages.ts";
import { TECHNIQUES, embedKinds, proseFiles } from "./techniques/index.ts";
import type { CheckContext, Prose, Technique } from "./techniques/technique.ts";

export type CheckResult = Effect.Success<ReturnType<typeof check>>;
export const check = (atlas: Atlas) => Effect.gen(function* () {
  const head = (yield* readText(atlas.facts("head.txt"))).trim();
  const lines = atlas.at(head);
  const facts = yield* Effect.cached(loadFacts(atlas));
  const tracked = new Set(yield* trackedFiles(atlas.git));
  const commits = new Map<string, boolean>();
  const hasCommit = (sha: string) =>
    commits.has(sha) ? Effect.succeed(commits.get(sha)!) : atlas.git("cat-file", "-e", `${sha}^{commit}`).pipe(
      Effect.as(true), Effect.orElseSucceed(() => false), Effect.tap((ok) => Effect.sync(() => commits.set(sha, ok))));
  const problems: Problem[] = [];
  const problem = (file: string, text: string, pending?: true) => void problems.push({ file, text, ...(pending && { pending }) });
  const claims: Claim[] = [];
  const files: { at: string; claims?: number; size?: string }[] = [];
  const file = ({ at, claims: own, size }: { at: string; claims?: readonly Claim[]; size?: string }) => {
    if (own) claims.push(...own);
    files.push({ at, ...(own && { claims: own.length }), ...(size && { size }) });
  };
  let unverified = 0;
  const todos: string[] = [];
  const notes: string[] = [];

  const evidenceFor = (file: string, p: string, a: number, b: number, where: string, read: Lines = lines) => Effect.gen(function* () {
    const fail = (error: string): LineEvidence => {
      problem(file, `${where}: ${p}#L${a}-L${b} ${error}`);
      return { path: p, start: a, end: b, ok: false, error };
    };
    if (read === lines && !tracked.has(p)) return fail("untracked path");
    const L = yield* read(p);
    if (!L) return fail("missing at atlas commit");
    if (a < 1 || b < a || b > L.length) return fail(`range outside 1-${L.at(-1) === "" ? L.length - 1 : L.length}`);
    const first = L[a - 1]!.trim();
    if (/^([)\]}][)\]},;.\s]*)?$/.test(first)) return fail(`starts on ${first ? `\`${first}\`` : "a blank line"}, which says nothing; start the range at the line the claim is about`);
    return { path: p, start: a, end: b, ok: true, sha256: hash16(L.slice(a - 1, b).join("\n")) } satisfies LineEvidence;
  });
  const citations = (file: string, items: RegExpExecArray[], where: string, read: Lines = lines): Io<Evidence[]> => Effect.forEach(items, (m) => m[4]
    ? Effect.map(hasCommit(m[4]), (ok): Evidence => { if (!ok) problem(file, `${where}: unknown commit ${m[4]}`); return { commit: m[4]!, ok }; })
    : ((r) => evidenceFor(file, r.path, r.start, r.end, where, read))(citedRange(m)));

  const pages = yield* loadPages(atlas);
  const slugs = new Set(pages.map((p) => p.slug));
  const prose = (p: Prose, text: string, offset: number) => Effect.gen(function* () {
    const own: Claim[] = [];
    for (const [li, { line, prose }] of markdownLines(text).entries()) {
      if (!prose) continue;
      const at = `${p.file}:${li + 1 + offset}`;
      if (/\bUNVERIFIED:/.test(line)) unverified++;
      if (/\bTODO:/.test(line)) todos.push(at);
      for (const m of line.matchAll(/\[\[([a-z0-9][a-z0-9/-]*)\]\]/g)) if (!slugs.has(m[1])) problem(p.file, `${at}: [[${m[1]}]] has no content/pages/${m[1]}.md`, true);
      for (const sentence of Map.groupBy(citationGroups(line), (g) => g.sentence).values()) {
        const evidence = yield* citations(p.file, sentence.flatMap((g) => g.items), at);
        for (const g of sentence) own.push({ id: `${p.slug}#${own.length + 1}`, key: hash16(p.slug + "\n" + g.claim), kind: p.kind, page: p.slug, line: li + 1 + offset, claim: g.claim, evidence });
      }
    }
    file({ at: p.file, claims: own });
  });

  const EMBED_RE = embedPattern(Object.keys(embedKinds));
  const texts = [...pages.map((p) => ({ prose: { file: p.slug, kind: "page", slug: p.slug }, text: p.body, offset: p.bodyOffset })),
    ...(yield* Effect.filter(proseFiles, (f) => exists(atlas.content(f.file)))).map((f) => ({ prose: f, text: "", offset: 0 }))];
  for (const t of texts) if (t.prose.kind !== "page") t.text = yield* readText(atlas.content(t.prose.file));
  const embeds: Embed[] = texts.flatMap((t) => proseEmbeds(EMBED_RE, t.text, t.prose.file, t.prose.slug, t.offset));

  for (const t of texts) yield* prose(t.prose, t.text, t.offset);
  for (const page of pages) if (page.kind !== "note") for (const u of uncitedEndings(EMBED_RE, page.body)) problem(page.slug, `${page.slug}:${u.line + page.bodyOffset}: ends without a citation: ${JSON.stringify(u.text.length > 80 ? u.text.slice(0, 79) + "…" : u.text)}; cite it, mark it UNVERIFIED:, or make the page kind: note`);
  for (const e of embeds) {
    const wanted = embedKinds[e.kind]!.files?.map((f) => f.replaceAll("{}", e.arg));
    if (wanted && !(yield* Effect.filter(wanted, (f) => exists(atlas.content(f)))).length) problem(e.file, `${e.at}: ${e.kind}:${e.arg} has no ${wanted.map((f) => `content/${f}`).join(" or ")}`, true);
  }
  const diagramKinds = Object.entries(embedKinds).flatMap(([k, e]) => (e.diagram ? [k] : []));
  const guide = embeds.filter((e) => e.file === "guide");
  if (pages.some((p) => p.slug === "guide")) {
    const pictures = guide.filter((e) => diagramKinds.includes(e.kind)).length;
    if (pictures < 3) problem("guide", `guide: ${pictures} diagrams; embed at least 3 (${diagramKinds.map((k) => `${k}:`).join(", ").replace(/, ([^,]+)$/, " or $1")})`);
  }

  const runs = new Map<object, Io<unknown>>();
  const ctx: CheckContext = {
    atlas, lines, facts, problem, file, evidenceFor, citations,
    todo: (at) => void todos.push(at),
    note: (line) => void notes.push(line),
    embeds: (kind) => embeds.filter((e) => e.kind === kind),
    result: <C,>(t: Technique<C, any>) => runs.get(t) as Io<C | null>,
  };
  for (const t of TECHNIQUES) runs.set(t, t.check ? yield* Effect.cached(t.check(ctx)) : Effect.succeed(null));
  const results = new Map<object, unknown>();
  for (const [t, run] of runs) results.set(t, yield* run);

  const byKey = new Map(claims.map((c) => [c.key, c]));
  const audits: Audit[] = [];
  const rows = yield* loadAudits(atlas);
  for (const { file, line, problems: ps } of rows) for (const p of ps) problem(`audits/${file}`, `${file}:${line}: ${p}`);
  const current = new Map(rows.flatMap(({ value: row }) => (row ? [[row.key, row] as const] : [])));
  for (const row of current.values()) {
    const c = byKey.get(row.key);
    if (!c) continue;
    audits.push({ page: c.page, claim: c.id, verdict: row.verdict, note: row.note, by: row.by });
    if (row.verdict === "wrong") problem(c.page, `${c.id}: audited wrong: ${row.note}; rewrite or delete the claim, which retires this row, or, if its text stays, have the verifier re-audit it`);
  }

  yield* writeJSONL(atlas.build("claims.jsonl"), claims.map((c) => ({ head, ...c })));
  return { head, claims, files, unverified, todos, notes, problems, audits, results };
});

export function checkText(r: CheckResult) {
  const L: string[] = [];
  L.push(`check @ ${r.head.slice(0, 8)}: ${plural(r.claims.length, "claim")}`);
  const problems = r.problems.filter((p) => !p.pending), pending = r.problems.filter((p) => p.pending);
  for (const at of new Set([...r.files.map((f) => f.at), ...r.problems.map((p) => p.file)])) {
    const f = r.files.find((x) => x.at === at), mine = problems.filter((p) => p.file === at).length, waiting = pending.filter((p) => p.file === at).length;
    L.push(`  ${at}: ${[f?.claims !== undefined && plural(f.claims, "claim"), f?.size, mine ? plural(mine, "problem") : "no problems", waiting && `${waiting} pending`].filter(Boolean).join("; ")}`);
  }
  if (r.audits.length) L.push(`audits: ${describeAudits(r.audits)}`);
  if (r.unverified) L.push(`UNVERIFIED markers: ${r.unverified}`);
  if (r.todos.length) L.push(`TODO markers: ${r.todos.length} (${r.todos.join(", ")})`);
  L.push(...r.notes);
  L.push(problems.length ? `${problems.length} problems:` : "no problems");
  for (const p of problems.slice(0, 60)) L.push("  " + p.text);
  if (problems.length > 60) L.push(`  … ${problems.length - 60} more`);
  if (pending.length) L.push(`${pending.length} pending, waiting on content not written yet or divergences and absences not judged yet; check exits 1 until then:`);
  for (const p of pending) L.push("  " + p.text);
  return L.join("\n");
}
