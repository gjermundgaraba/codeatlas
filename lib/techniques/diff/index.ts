import path from "node:path";
import * as Effect from "effect/Effect";
import { Argument, Command, Flag } from "effect/cli";
import { described, json, opt, withAtlas } from "../../core/cli.ts";
import { remove, writeText } from "../../core/io.ts";
import { lazy, type Technique } from "../technique.ts";

const diffCmd = Command.make("diff", { range: Argument.String("range").pipe(Argument.withDefault("HEAD~1..HEAD"), Argument.withDescription("<base>..<head> in the target (default HEAD~1..HEAD)")), id: opt(Flag.String("id").pipe(Flag.withDescription("the change page id (default from the range)"))), title: opt(Flag.String("title").pipe(Flag.withDescription("the page title, such as the pull request's (default the head commit's subject)"))), json }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { diff, diffText } = yield* Effect.promise(() => import("./diff.ts"));
    const { changePage, diagramImage, standalonePage } = yield* Effect.promise(() => import("./site.ts"));
    const r = yield* diff(atlas, c.range, { id: c.id, title: c.title });
    const page = atlas.build("changes", `${r.id}.html`), image = atlas.build("changes", `${r.id}.svg`);
    const drawn = yield* changePage(atlas, r);
    yield* writeText(page, yield* standalonePage(atlas, r, drawn));
    yield* (drawn.svg ? writeText(image, yield* diagramImage(drawn.svg)) : remove(image));
    if (c.json) { process.stdout.write(JSON.stringify(r, null, 1) + "\n"); return; }
    console.log(diffText(r));
    console.log(`page: ${path.relative(process.cwd(), page)} (one file; \`atlas build\` also adds it to the site)`);
}))).pipe(described("what a change (<base>..<head>) does, with no agent: the declarations and files it adds, edits and removes and their callers, new and removed dependencies, blast radius, new cycles, rules and divergences, missing co-change partners -> facts/changes/<id>.json and build/changes/<id>.html and .svg (the diagram alone)"));

export const diff: Technique = {
  name: "diff",
  commands: [diffCmd],
  check: (ctx) => lazy(() => import("./check.ts"), (m) => m.checkChanges(ctx)),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.diffSite(ctx)),
};
