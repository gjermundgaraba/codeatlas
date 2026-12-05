import * as Effect from "effect/Effect";
import type { Atlas } from "../../core/io.ts";
import { loadFacts } from "../../facts/load.ts";
import { AtlasError } from "../../core/config.ts";
import { QUESTION, answerText, ask, askQuestion, buildIndex, levels, matrix, matrixText, parseQueryEmbed, type Index, type IndexFacts, type Level, type Params, type QueryOpts, type QuestionArg } from "./core.ts";
import { pageEmbeds, type Page } from "../../claims/pages.ts";
import type { Problem } from "../../claims/claims.ts";

export interface QueryFlags extends QueryOpts, Partial<Record<QuestionArg, string>> { level?: Level }

function paramsFrom(cmd: string, args: string[], opts: QueryFlags): Params {
  if (cmd === "map") return { focus: opts.focus ?? args.join(" ") };
  const pos = [...args];
  return Object.fromEntries((QUESTION[cmd]?.args ?? []).map((k) => [k, opts[k] ?? pos.shift()]));
}

export const query = (atlas: Atlas, cmd: string, args: string[], opts: QueryFlags) => Effect.gen(function* () {
  const ix = buildIndex(yield* loadFacts(atlas));
  if (cmd === "matrix") {
    const level = opts.level ?? "module";
    if (!levels(ix).includes(level)) return yield* new AtlasError({ message: `no ${level} level in this atlas; available: ${levels(ix).join(", ")}` });
    const m = matrix(ix, { level, tests: !!opts.tests });
    return { text: matrixText(m), json: m };
  }
  const a = ask(ix, cmd, paramsFrom(cmd, args, opts), opts);
  if (a.error !== undefined) return yield* new AtlasError({ message: a.error });
  return { text: answerText(ix, a), json: a.json };
});

export function checkQueryEmbeds(facts: IndexFacts, pages: Page[]) {
  const problems: Problem[] = [];
  let ix: Index | null = null;
  for (const page of pages) {
    for (const { kind, arg, li } of pageEmbeds(page.body)) {
      if (kind !== "query") continue;
      const where = `${page.slug}:${li + 1 + page.bodyOffset}: query:${arg}`;
      const e = parseQueryEmbed(arg);
      const spec = QUESTION[e.q];
      if (!spec) { problems.push({ file: page.slug, text: `${where}: unknown question ${e.q} (use ${Object.keys(QUESTION).join(", ")})` }); continue; }
      if (e.unknown.length) problems.push({ file: page.slug, text: `${where}: unknown parameter ${e.unknown.join(", ")}` });
      const missing = spec.args.filter((k) => !e[k]);
      if (missing.length) { problems.push({ file: page.slug, text: `${where}: needs ${missing.join(" and ")}` }); continue; }
      ix ??= buildIndex(facts);
      const a = askQuestion(ix, e);
      if (a.error !== undefined) problems.push({ file: page.slug, text: `${where}: ${a.error.split("\n")[0]}` });
      else if (a.empty) problems.push({ file: page.slug, text: `${where}: the pinned answer is empty (${a.summary || "nothing found"})` });
    }
  }
  return problems;
}
