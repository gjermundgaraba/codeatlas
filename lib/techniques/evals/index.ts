import * as Effect from "effect/Effect";
import { listFiles } from "../../core/io.ts";
import { lazy, statusRow, type Technique } from "../technique.ts";

export const evals: Technique<unknown, "eval"> = {
  name: "evals",
  content: ["evals"],
  embeds: { eval: { diagram: false } },
  status: (atlas) => Effect.map(listFiles(atlas.content("evals"), ".json"), (fs) => [statusRow("evals", fs.length)]),
  check: (ctx) => lazy(() => import("./evals.ts"), (m) => m.checkEvals(ctx)),
  site: (ctx) => lazy(() => import("./evals.ts"), (m) => m.evalsSite(ctx)),
};
