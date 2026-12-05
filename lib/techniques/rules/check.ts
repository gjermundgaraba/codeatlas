import * as Effect from "effect/Effect";
import { exists, readText, remove, writeJSON } from "../../core/io.ts";
import { describeRules, parseRules, ruleFacts, runRules, type RulesResult } from "./rules.ts";
import { RULES_PROSE } from "./index.ts";
import type { CheckContext } from "../technique.ts";

export const checkRules = (ctx: CheckContext) => Effect.gen(function* () {
  const file = ctx.atlas.content(RULES_PROSE.file);
  if (!(yield* exists(file))) { yield* remove(ctx.atlas.build("rules.json")); return null; }
  const text = yield* readText(file);
  yield* ctx.prose(RULES_PROSE, text, 0);
  const facts = yield* ctx.facts;
  const r: RulesResult = runRules(ruleFacts(facts), facts.head, parseRules(text));
  for (const p of r.problems) ctx.problem(RULES_PROSE.file, p);
  yield* writeJSON(ctx.atlas.build("rules.json"), r);
  ctx.note(`rules: ${r.summary.rules} (${describeRules(r.summary)}); details in build/rules.json and \`atlas rules\``);
  return r;
});
