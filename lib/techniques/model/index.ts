import * as Effect from "effect/Effect";
import { Argument, Command } from "effect/cli";
import { described, withAtlas } from "../../core/cli.ts";
import { AtlasError } from "../../core/config.ts";
import { listFiles } from "../../core/io.ts";
import { plural, sample } from "../../core/text.ts";
import { lazy, statusRow, type Technique } from "../technique.ts";
import type { ModelChecked } from "./check.ts";

const modelCmd = Command.make("model", { views: Argument.variadic(Argument.String("view")).pipe(Argument.withDescription("the view ids to list (default every view)")) }, (c) => withAtlas((atlas) => Effect.gen(function* () {
    const { drawnView, drawnViewText, loadValidModel, modelStyles, viewerLayout } = yield* Effect.promise(() => import("./views.ts"));
    const m = yield* loadValidModel(atlas);
    if (!m) return yield* new AtlasError({ message: "no .c4 files in content/model" });
    const views = Object.values<any>(m.model.views).filter((v) => v.sourcePath);
    const unknown = c.views.filter((id) => !views.some((v) => v.id === id));
    if (unknown.length) return yield* new AtlasError({ message: `no model view ${unknown.join(", ")}; the views are ${views.map((v) => v.id).join(", ")}` });
    const parsed = new Map(m.parsedViews.map((v) => [v.id, v]));
    const styles = modelStyles(m.model);
    const drawn = yield* Effect.forEach(views.filter((v) => !c.views.length || c.views.includes(v.id)), (v) => Effect.map(viewerLayout(v, styles), (laid) => drawnViewText(drawnView(laid, parsed.get(v.id)))));
    console.log(drawn.join("\n\n"));
}))).pipe(described("what each model view draws: its nodes and edges, the nodes it draws with no edge, and the edges its rules name that LikeC4 left out"));

export const model: Technique<ModelChecked, "model"> = {
  name: "model",
  content: ["model"],
  embeds: { model: { diagram: true } },
  commands: [modelCmd],
  analyze: (atlas, inScope) => lazy(() => import("./generate.ts"), ({ generateModel }) => Effect.map(generateModel(atlas, inScope), (m) => {
    const u = m.units;
    return [
      `model: ${m.components} generated components, ${m.relations} relations -> content/model/components.generated.c4`,
      ...(u ? ["note" in u ? `model: componentsFrom "units": ${u.note}` : `model: units: ${u.components} components from services, ${u.entries} entry elements, ${u.externals} external systems, ${u.relations} unit relations${u.unattributed ? ` (${u.unattributed} needs from shared code not drawn)` : ""}`] : []),
      `model: ${m.unmatched.length} unplaced files${m.unmatched.length ? `: ${sample(m.unmatched, 12)}` : ""}`,
    ];
  })),
  status: (atlas) => Effect.gen(function* () {
    const { loadModel } = yield* Effect.promise(() => import("./views.ts"));
    const views = yield* loadModel(atlas).pipe(
      Effect.map((m) => {
        const ids: string[] = Object.values<any>(m?.model.views ?? {}).filter((v) => v.sourcePath).map((v) => v.id);
        return `${ids.length}${ids.length ? `: ${ids.join(", ")}` : ""}`;
      }),
      Effect.catchTag("ModelInvalid", (e) => Effect.succeed(`model invalid (${plural(e.errors.length, "error")}; \`atlas check\` lists them)`)));
    return [statusRow("model (.c4 files)", (yield* listFiles(atlas.content("model"), ".c4")).length), statusRow("  model views", views)];
  }),
  check: (ctx) => lazy(() => import("./check.ts"), (m) => m.checkModel(ctx)),
  site: (ctx, checked) => lazy(() => import("./site.ts"), (m) => m.modelSite(ctx, checked)),
};
