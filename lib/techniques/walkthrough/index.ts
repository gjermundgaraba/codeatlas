import path from "node:path";
import * as Effect from "effect/Effect";
import { Argument, Command, Flag } from "effect/cli";
import { bool, described, json, opt, withAtlas } from "../../core/cli.ts";
import { listFiles } from "../../core/io.ts";
import { lazy, statusRow, type Technique } from "../technique.ts";

const flowCmd = Command.make("flow", {
  entry: Argument.String("entry"),
  to: opt(Flag.String("to").pipe(Flag.withDescription("a,b: where the flow ends: each hop stops at the first of these declarations, services, external systems, outside routes or table:<name> it reaches"))),
  via: opt(Flag.String("via").pipe(Flag.withDescription("a,b: declarations the flow must pass through"))),
  then: opt(Flag.String("then").pipe(Flag.withDescription("e2,e3: entry points that continue the flow, in order"))),
  max: opt(Flag.Int("max").pipe(Flag.withDescription("steps besides the path's ends in the skeleton (default 12)"))),
  depth: opt(Flag.Int("depth").pipe(Flag.withDescription("call depth to trace (default 16)"))),
  noCross: bool("no-cross", "cross no queue tables"),
  id: opt(Flag.String("id").pipe(Flag.withDescription("the walkthrough id (default from the entry)"))),
  tree: bool("tree", "print every traced hop, and write no skeleton"), json,
  out: opt(Flag.String("out").pipe(Flag.withDescription("where to write the skeleton (default work/flows/<id>.json)"))),
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { flow, writeFlow } = yield* Effect.promise(() => import("./flow.ts"));
    const r = yield* flow(atlas, c.entry, c);
    if (c.json) { process.stdout.write(JSON.stringify(r.walkthrough, null, 1) + "\n"); return; }
    console.log(r.text);
    if (c.tree) return;
    console.log(`\nskeleton: ${path.relative(process.cwd(), yield* writeFlow(atlas, r, c))} (${r.walkthrough.steps.length} steps, ${r.walkthrough.steps.flatMap((s) => s.branches ?? []).length} branches, ${r.boundaries.length} boundaries on steps and branches); write its text, then copy it to content/walkthroughs/${r.id}.json`);
}))).pipe(described("walkthrough skeleton from the call graph -> work/flows/<id>.json"));

export const walkthrough: Technique<unknown, "walkthrough"> = {
  name: "walkthrough",
  content: ["walkthroughs"],
  embeds: { walkthrough: { diagram: true } },
  commands: [flowCmd],
  status: (atlas) => Effect.map(listFiles(atlas.content("walkthroughs"), ".json"), (fs) => [statusRow("walkthroughs", fs.length)]),
  check: (ctx) => lazy(() => import("./check.ts"), (m) => m.checkWalkthroughs(ctx)),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.walkthroughSite(ctx)),
};
