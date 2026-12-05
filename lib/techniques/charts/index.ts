import * as Effect from "effect/Effect";
import { lazy, type Technique } from "../technique.ts";
import { CHARTS } from "./charts.ts";

export const charts: Technique = {
  name: "charts",
  embeds: { chart: { diagram: false } },
  check: (ctx) => Effect.sync(() => {
    for (const e of ctx.embeds("chart")) if (!(CHARTS as readonly string[]).includes(e.arg)) ctx.problem(e.file, `${e.at}: chart:${e.arg} is not a chart; use ${CHARTS.join(", ")}`);
  }),
  site: (ctx) => lazy(() => import("./site.ts"), (m) => m.chartsSite(ctx)),
};
