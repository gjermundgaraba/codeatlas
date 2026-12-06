import { lazy, type Technique } from "../technique.ts";

export const evals: Technique<unknown, "eval"> = {
  content: [{ dir: "evals", ext: ".json" }],
  embeds: { eval: { diagram: false, files: ["evals/{}.json"] } },
  check: (ctx) => lazy(() => import("./evals.ts"), (m) => m.checkEvals(ctx)),
  site: (ctx) => lazy(() => import("./evals.ts"), (m) => m.evalsSite(ctx)),
};
