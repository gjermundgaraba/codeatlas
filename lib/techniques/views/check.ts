import path from "node:path";
import * as Effect from "effect/Effect";
import { listFiles } from "../../core/io.ts";
import { hash16, titleClaim } from "../../claims/claims.ts";
import { describeSize } from "../../core/budget.ts";
import { callsElsewhere, findScopes, usesOf, type Use } from "../../facts/calls.ts";
import type { Calls } from "../../facts/schema.ts";
import { loadDiagrams, type ParsedDiagram } from "./diagram.ts";
import type { CheckContext } from "../technique.ts";

export const checkViews = (ctx: CheckContext) => Effect.gen(function* () {
  const { problem, claims } = ctx;
  const written = new Set((yield* listFiles(ctx.atlas.content("views"))).map((f) => path.basename(f)));
  for (const e of ctx.embeds("view")) if (![".json", ".html"].some((x) => written.has(e.arg + x))) problem(e.file, `${e.at}: view:${e.arg} has no content/views/${e.arg}.json or .html`, true);
  const diagrams = yield* loadDiagrams(ctx.atlas);
  const facts = yield* ctx.facts;
  const { calls } = facts;
  const uses = calls ? usesOf(calls, facts) : [];
  for (const dg of diagrams) {
    const slug = `view/${dg.id}`, before = claims.length;
    for (const e of dg.problems) problem(slug, `${slug}: ${e}`);
    if (calls && dg.value) for (const m of missedTargets(calls, uses, dg.value)) problem(slug, `${slug} ${m}`);
    for (const r of dg.refs) {
      const ev = yield* ctx.evidenceFor(slug, r.path, r.start, r.end, `${slug} ${r.where}`);
      claims.push({ id: `${slug}#${r.where}`, key: hash16(`${slug}\n${r.where}\n${r.text}`), kind: "view", page: slug, line: 0, claim: r.text, evidence: [ev] });
    }
    if (dg.value?.title) titleClaim(claims, "view", slug, dg.value.title, before);
    ctx.file({ at: slug, claims: claims.length - before, ...(dg.value && { size: describeSize(dg.value.nodes.length, dg.value.edges.length) }) });
  }
});

function missedTargets(calls: Calls, uses: Use[], spec: ParsedDiagram): string[] {
  return spec.edges.flatMap((e, i) => {
    if (!e.ref || e.dashed) return [];
    const r = e.ref, label = spec.nodes.find((n) => n.id === e.to)?.label ?? "";
    const names = callsElsewhere(calls, uses, [r], new Set(findScopes(calls, label)));
    return names ? [`edge ${i + 1} ${e.from} -> ${e.to}: ${r.path}#L${r.start}-L${r.end} calls or names ${names}, not ${label}; point the edge at what these lines call, or cite the line that calls ${label}`] : [];
  });
}
