import * as Effect from "effect/Effect";
import { writeJSON, type Atlas, type Git } from "../../core/io.ts";
import type { Coupling, FileEdge, Files, GitSummary, Hotspots } from "../schema.ts";
import { changeSubjects } from "./graph.ts";

const MAX_CHANGESET = 30, MIN_REVS = 3, MIN_SHARED = 3, MIN_COUPLING = 30;
const NUMSTAT = /^\n?(\d+|-)\t(\d+|-)\t(.*)$/s;

interface Commit { sha: string; author: string; date: string; subject: string; files: string[]; churn: Map<string, number>; tested: Set<string> }
export type GitSignals = ReturnType<typeof signals>;

export const gitSignals = (git: Git, files: Files, edges: readonly FileEdge[], months = 12) =>
  Effect.map(
    git("log", "--no-merges", "--no-renames", "--numstat", "-z", `--since=${months}.months`, "--format=%H%x00%an%x00%ad%x00%s", "--date=short"),
    (log) => signals(parseLog(log, changeSubjects(files)), files, edges, months),
  );

export const analyzeGit = (atlas: Atlas, files: Files, edges: readonly FileEdge[]) => Effect.gen(function* () {
  const s = yield* gitSignals(atlas.git, files, edges, atlas.config.gitMonths);
  const facts = { hotspots: s.hotspots, coupling: s.coupling, "cochange-pairs": s.cochangePairs, commits: s.commits, "git-summary": s.summary };
  for (const [name, data] of Object.entries(facts)) yield* writeJSON(atlas.facts(`${name}.json`), data);
  return s.summary;
});

const parseLog = (log: string, subjects: Map<string, string>) => {
  const commits: Commit[] = [];
  const tokens = log.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const n = tokens[i].match(NUMSTAT);
    if (!n) {
      if (!tokens[i]) continue;
      const [sha, author, date, subject] = tokens.slice(i, i + 4);
      commits.push({ sha, author, date, subject, files: [], churn: new Map(), tested: new Set() });
      i += 3;
      continue;
    }
    const c = commits[commits.length - 1], [, added, deleted, p] = n;
    c.files.push(p);
    const entity = subjects.get(p);
    if (!entity || added === "-") continue;
    c.churn.set(entity, (c.churn.get(entity) ?? 0) + Number(added) + Number(deleted));
    if (entity !== p) c.tested.add(entity);
  }
  return commits;
};

const signals = (commits: Commit[], files: Files, edges: readonly FileEdge[], months: number) => {
  const revs = new Map<string, number>(), withTest = new Map<string, number>(), churn = new Map<string, number>(), pairs = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by);
  for (const c of commits) {
    for (const [f, n] of c.churn) { bump(revs, f); bump(withTest, f, +c.tested.has(f)); bump(churn, f, n); }
    if (c.churn.size > 1 && c.churn.size <= MAX_CHANGESET) {
      const fs = [...c.churn.keys()].sort();
      fs.forEach((a, i) => fs.slice(i + 1).forEach((b) => bump(pairs, `${a}\0${b}`)));
    }
  }
  const imports = new Set(edges.map((e) => `${e.from}\0${e.to}`));
  const hotspots: Hotspots = [...revs.keys()]
    .map((f) => ({ entity: f, revisions: revs.get(f)!, with_test: withTest.get(f)!, churn: churn.get(f)!, loc: files[f].loc, module: files[f].module }))
    .sort((a, b) => b.revisions - a.revisions || b.churn - a.churn);
  const cochangePairs = [...pairs].map(([k, shared]) => { const [a, b] = k.split("\0"); return { a, b, shared }; });
  const coupling: Coupling = cochangePairs
    .filter(({ a, b, shared }) => shared >= MIN_SHARED && revs.get(a)! >= MIN_REVS && revs.get(b)! >= MIN_REVS)
    .map(({ a, b, shared }) => ({
      entity: a, coupled: b, degree: Math.round((100 * shared) / ((revs.get(a)! + revs.get(b)!) / 2)), shared,
      cross_module: files[a].module !== files[b].module, imports: imports.has(`${a}\0${b}`) || imports.has(`${b}\0${a}`),
    }))
    .filter((c) => c.degree >= MIN_COUPLING)
    .sort((a, b) => b.degree - a.degree || b.shared - a.shared);
  const dates = commits.map((c) => c.date).sort();
  return {
    hotspots, coupling,
    cochangePairs: cochangePairs.filter((p) => p.shared >= 2),
    commits: commits.map(({ sha, author, date, subject, files }) => ({ sha, author, date, subject, files })),
    summary: {
      months, commits: commits.length, from: dates[0] ?? null, to: dates.at(-1) ?? null, entities: revs.size,
      coupled_pairs: coupling.length, hidden_coupled_pairs: coupling.filter((c) => !c.imports).length,
    } satisfies GitSummary,
  };
};
