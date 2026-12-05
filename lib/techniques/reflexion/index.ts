import * as Effect from "effect/Effect";
import { Command, Flag } from "effect/cli";
import { bool, described, json, opt, withAtlas } from "../../core/cli.ts";
import { lazy, type Technique } from "../technique.ts";
import { model } from "../model/index.ts";
import { REFLEXION_CLASSES, REFLEXION_LEVELS } from "./schema.ts";
import type { Reflexion } from "./reflexion.ts";

const reflexionCmd = Command.make("reflexion", {
  level: opt(Flag.Literals("level", REFLEXION_LEVELS).pipe(Flag.withDescription("list the rows of this level only (default every level that has rows)"))),
  class: opt(Flag.Literals("class", REFLEXION_CLASSES).pipe(Flag.withDescription("list the rows of this class only (default drift, absences and unjudged divergences)"))),
  evidence: Flag.Int("evidence").pipe(Flag.withDefault(5), Flag.withDescription("file:line examples to print under each row (default 5)")),
  packages: bool("packages", "instead of the rows, list each external package the code imports with the components that import it (with --json too)"),
  json,
}, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { loadFacts } = yield* Effect.promise(() => import("../../facts/load.ts"));
    const { packagesText, reflexionPackages, reflexionText, writeReflexion } = yield* Effect.promise(() => import("./reflexion.ts"));
    const { loadValidModel } = yield* Effect.promise(() => import("../model/views.ts"));
    if (c.packages) {
      const packages = reflexionPackages(atlas.config, yield* loadFacts(atlas));
      process.stdout.write((c.json ? JSON.stringify(packages, null, 2) : packagesText(packages)) + "\n");
      return;
    }
    const m = yield* loadValidModel(atlas);
    const r = yield* writeReflexion(atlas, m?.model ?? null, yield* loadFacts(atlas));
    process.stdout.write((c.json ? JSON.stringify(r, null, 2) : reflexionText(r, { level: c.level, cls: c.class, evidence: c.evidence })) + "\n");
}))).pipe(described("declared model vs actual dependencies: drift, unjudged divergences, absences, undocumented and convergences (--level container|component|unit, --class drift). Each regex in atlas.json reflexion.bind[].imports is tested against an import's full path, so ^@scope/pkg/sub matches a subpath import"));

export const reflexion: Technique<Reflexion | null> = {
  commands: [reflexionCmd],
  check: (ctx) => lazy(() => import("./check.ts"), (m) => Effect.flatMap(ctx.result(model), (checked) => m.checkReflexion(ctx, checked))),
  site: (_, r) => lazy(() => import("./site.ts"), (m) => m.reflexionSite(r)),
};
