import { lazy, type Technique } from "../technique.ts";

export const charts: Technique<unknown, "chart"> = {
  embeds: { chart: { diagram: false } },
  check: (ctx) => lazy(() => import("./charts.ts"), (m) => m.checkCharts(ctx)),
  site: (ctx) => lazy(() => import("./charts.ts"), (m) => m.chartsSite(ctx)),
};
