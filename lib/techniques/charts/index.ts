import * as Effect from "effect/Effect";
import { lazy, type Technique } from "../technique.ts";
export const CHARTS = ["hotspots", "coupling", "clusters", "modules"] as const;
export type Chart = (typeof CHARTS)[number];

export const charts: Technique<unknown, "chart"> = {
  name: "charts",
  embeds: { chart: { diagram: false } },
  check: (ctx) => Effect.sync(() => {
    for (const e of ctx.embeds("chart")) if (!(CHARTS as readonly string[]).includes(e.arg)) ctx.problem(e.file, `${e.at}: chart:${e.arg} is not a chart; use ${CHARTS.join(", ")}`);
  }),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.chartsSite(ctx)),
};
