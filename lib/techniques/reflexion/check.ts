import * as Effect from "effect/Effect";
import { callsElsewhere, usesOf } from "../../facts/calls.ts";
import { within } from "../model/views.ts";
import type { ModelChecked } from "../model/check.ts";
import { describeReflexion, writeReflexion, type Reflexion } from "./reflexion.ts";
import type { CheckContext } from "../technique.ts";

export const checkReflexion = (ctx: CheckContext, m: ModelChecked): Effect.Effect<Reflexion | null, any, any> => Effect.gen(function* () {
  if (!m || m.skipped !== null) return null;
  const facts = yield* ctx.facts;
  const r = yield* writeReflexion(ctx.atlas, m.model, facts);
  const crossesNoCode = new Set(r.unchecked.filter((u) => u.why.includes("runtime")).map((u) => u.id));
  const { calls, owner, files } = facts;
  if (calls) {
    const uses = usesOf(calls, facts);
    const ownsCode = (id: string, f: string) => !!owner[f] && within(id, `system.${owner[f]}`);
    for (const rel of m.relations) {
      if (crossesNoCode.has(rel.id)) continue;
      const owned = new Set(Object.keys(owner).filter((f) => !files[f].test && within(`system.${owner[f]}`, rel.target)));
      const cited = [...m.code].filter(([id]) => within(id, rel.target)).flatMap(([id, rs]) => rs.filter((t) => ownsCode(id, t.path)));
      const hits = Object.values(calls.scopes).filter((s) => owned.has(s.file) || cited.some((t) => s.file === t.path && s.start >= t.start && s.end <= t.end)).map((s) => s.id);
      const names = callsElsewhere(calls, uses, rel.ranges, new Set(hits));
      if (names) ctx.problem("model", `${rel.where}: its evidence calls or names ${names}, not code in ${rel.target}; cite the line that calls into ${rel.target}`);
    }
  }
  for (const p of r.problems) ctx.problem("reflexion", p);
  for (const p of r.unjudged) ctx.problem("reflexion", p, true);
  const found = describeReflexion(r);
  if (found) ctx.note(`reflexion: ${found}; \`atlas reflexion --class <class>\` lists them`);
  return r;
});
