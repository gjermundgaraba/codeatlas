import * as Effect from "effect/Effect";
import { listFiles } from "../../core/io.ts";
import { lazy, statusRow, type Technique } from "../technique.ts";

export const views: Technique<unknown, "view"> = {
  name: "views",
  content: ["views"],
  embeds: { view: { diagram: true } },
  status: (atlas) => Effect.map(listFiles(atlas.content("views")), (fs) => [statusRow("views", fs.filter((f) => /\.(json|html)$/.test(f)).length)]),
  check: (ctx) => lazy(() => import("./check.ts"), (m) => m.checkViews(ctx)),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.viewsSite(ctx)),
};
