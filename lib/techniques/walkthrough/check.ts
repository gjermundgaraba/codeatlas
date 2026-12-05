import * as Effect from "effect/Effect";
import { hash16, titleClaim } from "../../claims/claims.ts";
import { pinsLines, walkthroughLanes } from "./schema.ts";
import { loadWalkthroughs } from "./load.ts";
import type { CheckContext } from "../technique.ts";

export const checkWalkthroughs = (ctx: CheckContext) => Effect.gen(function* () {
  const { problem, claims } = ctx;
  const walkthroughs = yield* loadWalkthroughs(ctx.atlas);
  const ids = new Set(walkthroughs.map((w) => w.id));
  for (const e of ctx.embeds("walkthrough")) if (!ids.has(e.arg)) problem(e.file, `${e.at}: walkthrough:${e.arg} has no content/walkthroughs/${e.arg}.json`, true);
  for (const { id, value: spec, problems: shape } of walkthroughs) {
    const slug = `walkthrough/${id}`, before = claims.length;
    for (const p of shape) problem(slug, `${slug}: ${p}`);
    if (!spec) { ctx.file({ at: slug, claims: 0 }); continue; }
    const nodes = spec.steps.flatMap((s) => [s, ...s.branches]);
    if ([spec, ...nodes].some((x) => x.flow !== undefined)) problem(slug, `${slug}: delete the flow fields \`atlas flow\` left once every step is written`);
    const steps = spec.steps.length;
    if (steps < 3 || steps > 12) problem(slug, `${slug}: ${steps} main steps (3-12; branches do not count)`);
    for (const s of spec.steps) {
      if (!s.from || !s.to) problem(slug, `${slug}/${s.id}: name its from and to, the parts of the system its arrow in the diagram joins`);
      else if (s.from === s.to) problem(slug, `${slug}/${s.id}: its arrow starts and ends at ${s.from}; point its to at what it hands work to, or make it a branch of the step that calls it`);
    }
    const lanes = walkthroughLanes(spec);
    if (lanes.length > 8) problem(slug, `${slug}: ${lanes.length} lanes (${lanes.join(", ")}), at most 8; merge parts a reader need not tell apart`);
    const nodeIds = new Set(nodes.map((n) => n.id));
    for (const q of spec.quiz) {
      if (!nodeIds.has(q.node)) problem(slug, `${slug}: quiz node ${q.node} is not a node`);
      if (!(q.answer >= 0 && q.answer < q.options.length)) problem(slug, `${slug}: quiz answer out of range: ${q.q}`);
    }
    for (const [i, node] of nodes.entries()) {
      if (!node.label || !node.text) problem(slug, `${slug}/${node.id}: write its label and text (a skeleton from \`atlas flow\` leaves them empty)`);
      if (node.boundary && !node.boundary.note) problem(slug, `${slug}/${node.id}: a boundary needs a note saying how control gets across`);
      const evs = yield* Effect.forEach(node.code, (c) => Effect.gen(function* () {
        if (!c.expect.length) problem(slug, `${slug}/${node.id}: add at least one expect string so the snippet of ${c.path} is checked`);
        const ranges = yield* Effect.forEach(c.lines, ([a, b]) => ctx.evidenceFor(slug, c.path, a, b ?? a, `${slug}/${node.id}`));
        const L = (yield* ctx.lines(c.path)) ?? [];
        const text = ranges.filter((e) => e.ok).flatMap((e) => L.slice(e.start - 1, e.end)).join("\n");
        if (ranges.every((e) => e.ok)) for (const x of c.expect) {
          if (!text.includes(x)) problem(slug, `${slug}/${node.id}: expected ${JSON.stringify(x)} not in ${c.path} ${JSON.stringify(c.lines)}`);
          else if (!pinsLines(L.join("\n"), x)) problem(slug, `${slug}/${node.id}: expect ${JSON.stringify(x)} occurs more than once in ${c.path}, so it would still match if the lines moved; expect text only these lines have`);
        }
        return ranges;
      })).pipe(Effect.map((e) => e.flat()));
      claims.push({ id: `${slug}#${node.id}`, key: hash16(slug + "\n" + node.id + "\n" + node.text), kind: "walkthrough", page: slug, line: i + 1, claim: node.text, evidence: evs });
    }
    if (spec.title) titleClaim(claims, "walkthrough", slug, spec.title, before);
    if (spec.omits) claims.push({ id: `${slug}#omits`, key: hash16(`${slug}\nomits\n${spec.omits}`), kind: "walkthrough", page: slug, claim: spec.omits, evidence: [] });
    ctx.file({ at: slug, claims: claims.length - before });
  }
});
