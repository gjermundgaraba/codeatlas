import { lazy, type Technique } from "../technique.ts";

export const views: Technique<unknown, "view"> = {
  content: [{ dir: "views" }],
  embeds: { view: { diagram: true, files: ["views/{}.json", "views/{}.html"] } },
  check: (ctx) => lazy(() => import("./check.ts"), (m) => m.checkViews(ctx)),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.viewsSite(ctx)),
};
