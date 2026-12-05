import * as Effect from "effect/Effect";
import type { Atlas } from "../../core/io.ts";
import { loadFacts } from "../../facts/load.ts";
import { AtlasError } from "../../core/config.ts";
import { QUESTION, answerText, ask, askQuestion, buildIndex, levels, matrix, matrixText, parseQueryEmbed, type Index, type Level, type Params, type QueryOpts, type QuestionArg } from "./core.ts";
import type { CheckContext } from "../technique.ts";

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

export const checkQueryEmbeds = (ctx: CheckContext) => Effect.gen(function* () {
  const embeds = ctx.embeds("query").filter((e) => e.page);
  if (!embeds.length) return;
  let ix: Index | null = null;
  const facts = yield* ctx.facts;
  for (const { arg, file, at } of embeds) {
    const where = `${at}: query:${arg}`;
    const e = parseQueryEmbed(arg);
    const spec = QUESTION[e.q];
    if (!spec) { ctx.problem(file, `${where}: unknown question ${e.q} (use ${Object.keys(QUESTION).join(", ")})`); continue; }
    if (e.unknown.length) ctx.problem(file, `${where}: unknown parameter ${e.unknown.join(", ")}`);
    const missing = spec.args.filter((k) => !e[k]);
    if (missing.length) { ctx.problem(file, `${where}: needs ${missing.join(" and ")}`); continue; }
    ix ??= buildIndex(facts);
    const a = askQuestion(ix, e);
    if (a.error !== undefined) ctx.problem(file, `${where}: ${a.error.split("\n")[0]}`);
    else if (a.empty) ctx.problem(file, `${where}: the pinned answer is empty (${a.summary || "nothing found"})`);
  }
});
