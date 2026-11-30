import * as Effect from "effect/Effect";
import { loadFacts, type Atlas } from "./io.ts";
import { fail } from "./util.ts";
import { QUESTION, answerText, ask, askQuestion, buildIndex, levels, matrix, matrixText, readQuestion, unknownKeys, type Index, type IndexFacts, type Params, type QueryOpts, type QuestionArg } from "./query-core.ts";
import { markdownLines, type Page } from "./content.ts";

export interface QueryFlags extends QueryOpts, Partial<Record<QuestionArg, string>> { level?: string }

function paramsFrom(cmd: string, args: string[], opts: QueryFlags): Params {
  if (cmd === "map") return { focus: opts.focus ?? args.join(" ") };
  const pos = [...args];
  return Object.fromEntries((QUESTION[cmd]?.args ?? []).map((k) => [k, opts[k] ?? pos.shift()]));
}

export const query = (atlas: Atlas, cmd: string, args: string[], opts: QueryFlags) =>
  Effect.map(loadFacts(atlas), (facts) => answer(buildIndex(facts), cmd, args, opts));

function answer(ix: Index, cmd: string, args: string[], opts: QueryFlags) {
  if (cmd === "matrix") {
    const level = opts.level ?? "module";
    if (!levels(ix).includes(level)) fail(`no ${level} level in this atlas; available: ${levels(ix).join(", ")}`);
    const m = matrix(ix, { level, tests: !!opts.tests });
    return { text: matrixText(m), json: m };
  }
  const a = ask(ix, cmd, paramsFrom(cmd, args, opts), opts);
  if (a.error !== undefined) fail(a.error);
  return { text: answerText(ix, a), json: a.json };
}

export const QUERY_EMBED_RE = /!\[([^\]]*)\]\(query:([^)\s]+)\)/g;

export function parseQueryEmbed(arg: string) {
  const [q, qs = ""] = arg.split("?");
  const u = new URLSearchParams(qs);
  const unknown = unknownKeys(u);
  u.set("q", q);
  return { ...readQuestion(u), unknown };
}

export function checkQueryEmbeds(facts: Required<IndexFacts>, pages: Page[]) {
  const problems: string[] = [];
  let ix: Index | null = null;
  for (const page of pages) {
    markdownLines(page.body).forEach(({ line, prose }, li) => {
      if (!prose) return;
      for (const m of line.matchAll(QUERY_EMBED_RE)) {
        const where = `${page.slug}:${li + 1 + page.bodyOffset}: query:${m[2]}`;
        const e = parseQueryEmbed(m[2]);
        const spec = QUESTION[e.q];
        if (!spec) { problems.push(`${where}: unknown question ${e.q} (use ${Object.keys(QUESTION).join(", ")})`); continue; }
        if (e.unknown.length) problems.push(`${where}: unknown parameter ${e.unknown.join(", ")}`);
        const missing = spec.args.filter((k) => !e[k]);
        if (missing.length) { problems.push(`${where}: needs ${missing.join(" and ")}`); continue; }
        ix ??= buildIndex(facts);
        const a = askQuestion(ix, e);
        if (a.error !== undefined) problems.push(`${where}: ${a.error.split("\n")[0]}`);
        else if (a.empty) problems.push(`${where}: the pinned answer is empty (${a.summary || "nothing found"})`);
      }
    });
  }
  return problems;
}
